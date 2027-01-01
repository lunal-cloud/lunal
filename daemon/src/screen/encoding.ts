/** A screen's pictures as they're given to ffmpeg one by one: 4 bytes a pixel, blue first. */
export interface Picture {
  width: number
  height: number
}

/** The Windows desktop, read by ffmpeg itself, without its cursor: the browser shows its own, which never lags. */
export const WINDOWS_SOURCE = ['-f', 'gdigrab', '-framerate', '60', '-draw_mouse', '0', '-i', 'desktop']

/**
 * How a screen becomes video, for ffmpeg: from what it reads itself, 60
 * pictures a second, those with nothing new left out, or from pictures on its
 * input, each of them. It starts without looking into what comes first. Never
 * with `-fflags nobuffer`: that has it hold each picture until the next.
 */
export const encoding = (source: string[] | Picture) => {
  const given = !Array.isArray(source)
  return [
    ...['-hide_banner', '-loglevel', 'error'],
    ...['-probesize', '32', '-analyzeduration', '0'],
    ...(given
      ? ['-f', 'rawvideo', '-pixel_format', 'bgra', '-video_size', `${source.width}x${source.height}`, '-framerate', '60', '-i', 'pipe:0']
      : source),
    '-an',
    // Even sizes, which H.264 needs. A frame the same as the last is dropped before it's encoded.
    '-vf',
    `scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=neighbor:out_color_matrix=bt709:out_range=tv,format=yuv420p${given ? '' : ',mpdecimate=hi=0:lo=0:frac=0'}`,
    ...['-fps_mode', 'passthrough'],
    ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'],
    ...['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'superfast', '-tune', 'zerolatency', '-crf', '16', '-g', '600'],
    // Looks far for where things moved from: scrolling takes a quarter of the data, and no more time.
    ...['-x264-params', 'me=umh:merange=64'],
    ...['-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', 'pipe:1'],
  ]
}
