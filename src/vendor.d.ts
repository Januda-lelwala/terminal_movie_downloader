declare module 'fs-chunk-store' {
  export default class FSChunkStore {
    constructor(length: number, options?: any);
    put(index: number, data: Buffer, callback: (error?: Error) => void): void;
    get(index: number, options: any, callback?: (error: Error | null, data: Buffer) => void): void;
    close(callback: (error?: Error) => void): void;
    destroy(callback: (error?: Error) => void): void;
  }
}
