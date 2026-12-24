import { promises as fs } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

// The caller can only follow the file chosen via the native picker. The renderer
// never supplies an arbitrary path to read. Tail complete UTF-8 lines only.
export class GameLogTail {
  private decoder = new StringDecoder('utf8');
  private carry = '';
  private cursor = 0;
  private identity = '';
  private busy = false;
  constructor(private readonly file: string) {}
  async start() {
    if (!/\.(log|txt)$/i.test(this.file)) throw Error('请选择游戏日志（.log 或 .txt）');
    const stat = await fs.lstat(this.file);
    if (!stat.isFile()) throw Error('请选择普通日志文件');
    this.identity = String(stat.ino);
    this.cursor = stat.size;
  }
  async poll() {
    if (this.busy) return '';
    this.busy = true;
    try {
      if (!(await fs.lstat(this.file)).isFile()) throw Error('日志文件不可用');
      const handle = await fs.open(this.file, 'r');
      try {
        const stat = await handle.stat();
        if (stat.size < this.cursor || String(stat.ino) !== this.identity) {
          this.cursor = 0;
          this.carry = '';
          this.decoder = new StringDecoder('utf8');
          this.identity = String(stat.ino);
        }
        const size = Math.min(256 * 1024, stat.size - this.cursor);
        if (!size) return '';
        const buffer = Buffer.alloc(size);
        const {bytesRead} = await handle.read(buffer, 0, size, this.cursor);
        this.cursor += bytesRead;
        const contents = this.carry + this.decoder.write(buffer.subarray(0, bytesRead));
        const cut = contents.lastIndexOf('\n') + 1;
        this.carry = contents.slice(cut).slice(-65536);
        return contents.slice(0, cut);
      } finally { await handle.close(); }
    } finally { this.busy = false; }
  }
}
