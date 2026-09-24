declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array
}

declare module 'imagetracerjs' {
  interface ImageTracerApi {
    imagedataToTracedata(image: { width: number; height: number; data: Uint8ClampedArray }, options?: Record<string, unknown>): any
    svgpathstring(tracedata: any, layer: number, path: number, options: Record<string, unknown>): string
  }
  const imageTracer: ImageTracerApi
  export default imageTracer
}
