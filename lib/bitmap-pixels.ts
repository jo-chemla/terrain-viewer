// Reading the pixels of a decoded tile without the browser changing them
// (through a VideoFrame, no canvas noise): the code lives in packages/dem-core
// (@iconem/dem-core); this module keeps the app's import path.
export { RAW_BITMAP, readBitmapPixels, readCanvasPixels, canvasReadIsExact, setNoisyCanvasListener, type BitmapPixels } from "@iconem/dem-core"
