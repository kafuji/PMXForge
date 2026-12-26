/** 表示・姿勢・物理・モーションをまとめて動かす。React からは独立している。 */
import type { PmxModel } from "@pmxforge/core";
import { loadPhysicsEngine, ModelRuntime, MotionPlayer, readVmd, runPhysicsTest } from "@pmxforge/runtime";
import type { PhysicsEngine, PhysicsReport, PhysicsSettings, PhysicsTestOptions, PhysicsWorld, VmdMotion } from "@pmxforge/runtime";
import { Viewport } from "@pmxforge/render";
import type { TextureSource } from "@pmxforge/render";
import wasmUrl from "ammojs-typed/ammo.wasm.wasm?url";

const shakeSeconds = 2.4;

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
  /** 読み込んだモーションを姿勢に当てているか。外しているあいだはレストポーズにする */
  motionOn = true;
  /** 外したときに再生中だったか。当て直したら続きから再生する */
  private resume = false;
  /** 利用者が決めたモーフの強さ（名前ごと）。モーションが動かした分は含まない */
  private readonly weights = new Map<string, number>();
  private shaking = 0;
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
    this.shaking = 0;
    this.time = 0;
    this.playing = this.resume = false;
    this.weights.clear();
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
      this.shaking = 0;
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
    this.world?.reset();
    this.viewport.invalidate();
  }
  /** 体を左右上下に揺らして、髪や服の動きを確かめる。 */
  shake(): void {
    this.shaking = shakeSeconds;
    this.viewport.invalidate();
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
  /** モーションを読み込んだまま、当てるか、外してレストポーズに戻すか。時刻は変えない */
  setMotion(on: boolean): void {
    if (on === this.motionOn) return;
    this.motionOn = on;
    if (!on) { this.resume = this.playing; this.playing = false; }
    // 姿勢が飛ぶので、物理は新しい姿勢から始める
    this.world?.reset();
    this.restPose();
    if (on) this.play(this.resume);
  }
  seek(seconds: number): void {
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
    this.runtime.resetPose();
    this.runtime.model.morphs.forEach(({ name }, i) => { this.runtime!.morphWeights[i] = this.weights.get(name) ?? 0; });
    this.pose();
  }
  private pose(): void {
    if (!this.runtime) return;
    this.applied?.apply(this.runtime, this.time);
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
    if (this.playing) this.player?.apply(runtime, this.time);
    if (this.shaking > 0) {
      this.shaking = Math.max(0, this.shaking - dt);
      const t = shakeSeconds - this.shaking, fade = Math.min(1, this.shaking / 0.4, t / 0.2);
      const x = Math.sin(t * Math.PI * 2 * 1.4) * 2.5 * fade, y = Math.sin(t * Math.PI * 2 * 2.1) * 0.8 * fade;
      runtime.model.bones.forEach((b, i) => {
        if (b.parent < 0) { runtime.poseTranslations[i * 3] = x; runtime.poseTranslations[i * 3 + 1] = y; }
      });
    }
    const moving = this.world !== null || this.playing || this.shaking > 0;
    if (moving) runtime.evaluate(this.world ? dt : 0);
    return moving;
  }
}
