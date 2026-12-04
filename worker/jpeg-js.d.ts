declare module 'jpeg-js' {
  export function decode(
    data: Uint8Array | ArrayBuffer,
    options?: {
      useTArray?: boolean
      formatAsRGBA?: boolean
      tolerantDecoding?: boolean
      maxResolutionInMP?: number
      maxMemoryUsageInMB?: number
      colorTransform?: boolean
    },
  ): { width: number; height: number; data: Uint8Array }
}
