/** 小さなファイルだけの zip を作る。圧縮はしない。中身が同じなら、いつも同じバイトになる。 */
import { crc32 } from "node:zlib";

export function zip(files) {
  const bodies = [], list = [];
  let at = 0;
  for (const [name, data] of files) {
    const path = Buffer.from(name), common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800, 2); // 名前は UTF-8
    common.writeUInt16LE(0x21, 8); // 日付は 1980-01-01
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    const body = Buffer.concat([Buffer.from("PK\x03\x04"), common, path, data]);
    bodies.push(body);
    list.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), common, place, path]));
    at += body.length;
  }
  const index = Buffer.concat(list), end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, index, end]);
}
