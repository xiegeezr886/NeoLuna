export interface QrFit {
  /** CSS pixels; the device size is what was rounded to a whole multiple. */
  width: number
  height: number
  /** Draw with nearest-neighbour sampling, which keeps the modules square. */
  pixelated: boolean
}

// A phone camera reads crisp modules best, so the QR is never stretched to an
// arbitrary size. When the box can hold a whole number of image pixels per
// device pixel, it is drawn at that integer scale with nearest-neighbour
// sampling; only a QR too large for the box is shrunk, smoothly. The rule is the
// one the gateway's own QR window uses (src/qr-alert.js).
export function fitQr(imageWidth: number, imageHeight: number, boxCss: number, dpr = 1): QrFit {
  const device = boxCss * dpr
  const scale = Math.floor(Math.min(device / imageWidth, device / imageHeight))
  if (scale >= 1) {
    return { width: (imageWidth * scale) / dpr, height: (imageHeight * scale) / dpr, pixelated: true }
  }
  const ratio = Math.min(boxCss / imageWidth, boxCss / imageHeight)
  return { width: Math.floor(imageWidth * ratio), height: Math.floor(imageHeight * ratio), pixelated: false }
}
