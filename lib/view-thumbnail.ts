const THUMBNAIL_MAX_PX = 1200

/** The Share dialog's snapshot as a JPEG no wider or taller than 1200 px:
 *  about 150 KB, well under any server's blob limit, enough for a link
 *  preview. The picture of a saved view, wherever it is saved. */
export async function toViewThumbnail(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, THUMBNAIL_MAX_PX / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be encoded"))), "image/jpeg", 0.82))
}
