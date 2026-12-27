/** 表示・姿勢・物理・モーションをまとめて動かす。React からは独立している。 */
import type { PmxModel } from "@pmxforge/core";
import { applyPose, loadPhysicsEngine, ModelRuntime, MotionPlayer, partway, readPose, readVmd, restPose, runPhysicsTest, Shaker } from "@pmxforge/runtime";
import type { Pose, PhysicsEngine, PhysicsReport, PhysicsSettings, PhysicsTestOptions, PhysicsWorld, ShakeKind, VmdMotion } from "@pmxforge/runtime";
import { Viewport } from "@pmxforge/render";
import type { TextureSource } from "@pmxforge/render";
import wasmUrl from "ammojs-typed/ammo.wasm.wasm?url";

export class Stage {
  readonly viewport: Viewport;
  runtime: ModelRuntime | null = null;
  playing = false;
  time = 0;
  speed = 1;
  /** モーションの時刻が進んだとき。毎フレーム呼ばれる */
  onTime: (() => void) | null = null;
  private engine: Promise<PhysicsEngine> | null = null;
  private world: PhysicsWorld | null = null;
  private settings: Partial<PhysicsSettings> = {};
  private player: MotionPlayer | null = null;
  private motion: VmdMotion | null = null;
  /** 読み込んだモーションを姿勢に当てているか。外しているあいだは、利用者のポーズ（なければレストポーズ）にする */
  motionOn = true;
  /** 外したときに再生中だったか。当て直したら続きから再生する */
  private resume = false;
  /** 利用者が決めたモーフの強さ（名前ごと）。モーションが動かした分は含まない */
  private readonly weights = new Map<string, number>();
  /** 利用者が付けたポーズ。モーションを当てているあいだは、使わない */
  private userPose: Pose = restPose;
  /** 揺らしている間の動きと、始めてからの秒数 */
  private shaker: Shaker | null = null;
  private shakeTime = 0;
  private wanted = false;

  constructor(container: HTMLElement) {
    this.viewport = new Viewport(container);
    this.viewport.onFrame = (dt) => this.frame(dt);
  }

  get model(): PmxModel | null { return this.runtime?.model ?? null; }
  get duration(): number { return this.player?.durationSeconds ?? 0; }

  async load(model: PmxModel, textures: TextureSource): Promise<void> {
    this.disposeWorld();
    this.runtime = new ModelRuntime(model);
    this.shaker = null;
    this.time = 0;
    this.playing = this.resume = false;
    this.weights.clear();
    this.userPose = restPose;
    if (this.motion) this.player = new MotionPlayer(this.motion, model);
    this.applied?.apply(this.runtime, 0);
    this.runtime.evaluate(0);
    const loading = this.viewport.setModel(this.runtime, textures);
    if (this.wanted) await this.setPhysics(true);
    await loading;
  }

  dispose(): void {
    this.wanted = false;
    this.disposeWorld();
    this.viewport.dispose();
  }

  show(model: PmxModel): void {
    const before = this.runtime?.model;
    if (!this.runtime || !before || before === model) return;
    // ボーンの番号が変わることがあるので、次のフレームで重ね直す
    this.shaker?.lift(this.runtime);
    this.runtime.updateModel(model);
    this.viewport.modelChanged(before, model);
    this.viewport.invalidate();
  }

  private loadEngine(): Promise<PhysicsEngine> {
    return this.engine ??= loadPhysicsEngine({ locateFile: () => wasmUrl });
  }
  private disposeWorld(): void {
    this.runtime?.setPhysics(null);
    this.world?.dispose();
    this.world = null;
  }

  async setPhysics(on: boolean): Promise<void> {
    this.wanted = on;
    if (!on) {
      this.disposeWorld();
      this.restPose();
      return;
    }
    const engine = await this.loadEngine();
    if (!this.wanted || !this.runtime || this.world) return;
    this.world = engine.createWorld(this.runtime.model, this.settings);
    this.runtime.setPhysics(this.world);
    this.world.reset();
    this.viewport.invalidate();
  }
  setPhysicsSettings(settings: PhysicsSettings): void {
    this.settings = settings;
    if (this.world) this.world.settings = settings;
    this.viewport.invalidate();
  }
  resetPhysics(): void {
    if (this.shaker) { this.stopShake(); this.runtime?.evaluate(0); }
    this.world?.reset();
    this.viewport.invalidate();
  }
  /** 体を動かして、髪や服の動きを確かめる。モーションを当てていれば、その上に重ねる。 */
  shake(kind: ShakeKind): void {
    this.stopShake();
    this.shaker = new Shaker(kind);
    this.shakeTime = 0;
    this.viewport.invalidate();
  }
  private stopShake(): void {
    if (this.runtime) this.shaker?.lift(this.runtime);
    this.shaker = null;
  }
  async test(model: PmxModel, options: PhysicsTestOptions): Promise<PhysicsReport> {
    return runPhysicsTest(await this.loadEngine(), model, { physics: this.settings, ...options });
  }

  loadMotion(bytes: Uint8Array): { bones: number; morphs: number } {
    if (!this.runtime) throw new Error("先にモデルを開いてください");
    const motion = readVmd(bytes);
    const player = new MotionPlayer(motion, this.runtime.model);
    this.motion = motion;
    this.player = player;
    this.motionOn = true;
    this.time = 0;
    this.world?.reset();
    // 前のモーションが動かした分を残さない
    this.restPose();
    this.onTime?.();
    return player.matched;
  }
  clearMotion(): void {
    this.motion = null;
    this.player = null;
    this.playing = this.resume = false;
    this.time = 0;
    this.world?.reset();
    this.restPose();
  }
  private get applied(): MotionPlayer | null { return this.motionOn ? this.player : null; }
  /** モーションを読み込んだまま、当てるか、外すか。時刻は変えない */
  setMotion(on: boolean): void {
    if (on === this.motionOn) return;
    this.motionOn = on;
    if (!on) { this.resume = this.playing; this.playing = false; }
    // 姿勢が飛ぶので、物理は新しい姿勢から始める
    this.world?.reset();
    this.restPose();
    if (on) this.play(this.resume);
  }
  /** ポーズを当てる。jump: 続きの動きではなく、姿勢が飛ぶ（物理は新しい姿勢から始める） */
  setPose(pose: Pose, jump: boolean): void {
    this.userPose = pose;
    if (!this.runtime || this.applied) return;
    if (jump) { this.world?.reset(); this.restPose(); return; }
    this.shaker?.lift(this.runtime);
    this.pose();
  }
  /**
   * 画面の姿勢も揺れも変えずに、別の姿にして run を動かす。run は、終わるまで待たずに描ききること。
   * settle 秒だけ、揺れものを動かしてから見る。初期姿勢から少しずつ曲げるので、足がスカートを突き抜けない。
   */
  async aside<T>({ pose, morphs }: { pose?: Pose; morphs?: readonly (readonly [number, number])[] }, settle: number, run: () => T): Promise<T> {
    const engine = settle > 0 ? await this.loadEngine() : null, { runtime } = this;
    if (!runtime) throw new Error("先にモデルを開いてください");
    const world = engine?.createWorld(runtime.model, this.settings) ?? null;
    try {
      return runtime.aside(world, () => {
        if (morphs) { runtime.morphWeights.fill(0); for (const [i, weight] of morphs) runtime.morphWeights[i] = weight; }
        if (world) {
          const goal = pose ?? readPose(runtime), step = 1 / 60, bending = 0.8;
          for (let t = 0; t < bending + settle; t += step) { applyPose(runtime, partway(goal, Math.min(1, t / bending))); runtime.evaluate(step); }
        }
        if (pose) applyPose(runtime, pose);
        runtime.evaluate(0);
        return run();
      });
    } finally {
      world?.dispose();
      this.viewport.invalidate();
    }
  }
  /** 今の姿勢を調べる。runtime を書き換えたら、あとで setPose で当て直すこと */
  study<T>(run: (runtime: ModelRuntime) => T): T {
    if (!this.runtime) throw new Error("先にモデルを開いてください");
    if (this.shaker) { this.stopShake(); this.runtime.evaluate(0); }
    return run(this.runtime);
  }
  seek(seconds: number): void {
    this.stopShake();
    this.time = seconds;
    this.motionOn = true;
    this.world?.reset();
    this.pose();
    this.onTime?.();
  }
  play(on: boolean): void {
    if (on) this.setMotion(true);
    this.playing = on && this.player !== null;
    if (this.playing && this.time >= this.duration) this.seek(0);
    this.viewport.invalidate();
  }
  setMorph(index: number, weight: number): void {
    if (!this.runtime) return;
    this.weights.set(this.runtime.model.morphs[index].name, weight);
    this.runtime.morphWeights[index] = weight;
    this.runtime.evaluate(0);
    this.viewport.invalidate();
  }
  resetMorphs(): void {
    this.weights.clear();
    this.runtime?.morphWeights.fill(0);
    this.runtime?.evaluate(0);
    this.viewport.invalidate();
  }

  private restPose(): void {
    if (!this.runtime) return;
    this.stopShake();
    this.runtime.resetPose();
    this.runtime.model.morphs.forEach(({ name }, i) => { this.runtime!.morphWeights[i] = this.weights.get(name) ?? 0; });
    this.pose();
  }
  private pose(): void {
    if (!this.runtime) return;
    if (this.applied) this.applied.apply(this.runtime, this.time); else applyPose(this.runtime, this.userPose);
    this.runtime.evaluate(0);
    this.viewport.invalidate();
  }

  private frame(dt: number): boolean {
    const runtime = this.runtime;
    if (!runtime) return false;
    if (this.playing) {
      this.time += dt * this.speed;
      if (this.time >= this.duration) {
        this.time = 0;
        this.world?.reset();
      }
      this.onTime?.();
    }
    this.shaker?.lift(runtime);
    if (this.playing) this.player?.apply(runtime, this.time);
    const moving = this.world !== null || this.playing || this.shaker !== null;
    if (this.shaker) {
      this.shakeTime += dt;
      this.shaker.apply(runtime, this.shakeTime);
      if (this.shakeTime >= this.shaker.seconds) this.shaker = null;
    }
    if (moving) runtime.evaluate(this.world ? dt : 0);
    return moving;
  }
}
