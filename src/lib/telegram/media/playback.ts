import type { CheerioAPI } from 'cheerio'
import type { IndexedStaticProxyOptions, MessageSelection, StaticProxyOptions } from '../types'
import { getProxiedUrl } from '../url'
import { STYLE_URL_REGEX } from './utils'

function extractThumbUrl($: CheerioAPI, message: MessageSelection, selector: string): string | undefined {
  return message.find(selector).first().attr('style')?.match(STYLE_URL_REGEX)?.[1]
}

export function getVideo($: CheerioAPI, message: MessageSelection, options: IndexedStaticProxyOptions): string {
  const { staticProxy = '' } = options
  const video = message.find('.tgme_widget_message_video_wrap video')
  const videoSrc = video.attr('src')
  const videoThumb = extractThumbUrl($, message, '.tgme_widget_message_video_wrap .tgme_widget_message_video_thumb')

  if (videoSrc) {
    video.attr('src', getProxiedUrl(staticProxy, videoSrc))
  }

  if (videoThumb && !video.attr('poster')) {
    video.attr('poster', getProxiedUrl(staticProxy, videoThumb))
  }

  video
    .attr('controls', '')
    // `none` prevents browsers from eagerly downloading multi-megabyte MP4 files
    // during initial page load while the proxied `poster` still renders a preview.
    .attr('preload', 'none')
    .attr('playsinline', '')
    .attr('webkit-playsinline', '')

  const roundVideo = message.find('.tgme_widget_message_roundvideo_wrap video')
  const roundVideoSrc = roundVideo.attr('src')
  const roundVideoThumb = extractThumbUrl($, message, '.tgme_widget_message_roundvideo_wrap .tgme_widget_message_roundvideo_thumb')

  if (roundVideoSrc) {
    roundVideo.attr('src', getProxiedUrl(staticProxy, roundVideoSrc))
  }

  if (roundVideoThumb && !roundVideo.attr('poster')) {
    roundVideo.attr('poster', getProxiedUrl(staticProxy, roundVideoThumb))
  }

  roundVideo
    .attr('controls', '')
    .attr('preload', 'none')
    .attr('playsinline', '')
    .attr('webkit-playsinline', '')

  return $.html(video) + $.html(roundVideo)
}

export function getAudio($: CheerioAPI, message: MessageSelection, options: StaticProxyOptions): string {
  const { staticProxy = '' } = options
  const audio = message.find('.tgme_widget_message_voice')
  const audioSrc = audio.attr('src')

  if (audioSrc) {
    audio.attr('src', getProxiedUrl(staticProxy, audioSrc))
  }

  audio
    .attr('controls', '')
    .attr('preload', 'none')
  return $.html(audio)
}
