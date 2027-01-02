/** What can be picked as a profile picture. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
/** It's shown small, so a bigger one is only slower. */
const SIZE = 512

/** The square in the middle of a picture this size, and how big it's kept. */
export const middleSquare = (width: number, height: number) => {
  const side = Math.min(width, height)
  return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), side, size: Math.min(side, SIZE) }
}

/** The middle of a picture as a small square PNG, ready to upload. */
export const squarePicture = async (file: Blob) => {
  const unreadable = new Error('Use a PNG, JPEG, WebP or GIF.')
  if (!PICTURE_TYPES.includes(file.type)) throw unreadable
  const picture = await createImageBitmap(file).catch(() => {
    throw unreadable
  })
  const { x, y, side, size } = middleSquare(picture.width, picture.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  if (context) context.imageSmoothingQuality = 'high'
  context?.drawImage(picture, x, y, side, side, 0, 0, size, size)
  picture.close()
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(unreadable)), 'image/png'))
}
