import { load } from 'cheerio'
import { describe, expect, it } from 'vitest'
import { getVideo } from './playback'

describe('video renderer', () => {
  it('defers every video with preload=none and attaches proxied poster thumbnail', () => {
    const $ = load(`
      <div class="message">
        <div class="tgme_widget_message_video_wrap">
          <i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn-telegram.org/thumb.webp')"></i>
          <video src="https://cdn-telegram.org/video.mp4"></video>
        </div>
        <div class="tgme_widget_message_roundvideo_wrap">
          <video src="https://cdn-telegram.org/round.mp4"></video>
        </div>
      </div>
    `)

    const rendered = load(getVideo($, $('.message'), { staticProxy: '/static/', index: 0 }))
    const videos = rendered('video')

    expect(videos).toHaveLength(2)
    expect(videos.eq(0).attr('src')).toBe('/static/https://cdn-telegram.org/video.mp4')
    expect(videos.eq(0).attr('poster')).toBe('/static/https://cdn-telegram.org/thumb.webp')
    expect(videos.eq(1).attr('src')).toBe('/static/https://cdn-telegram.org/round.mp4')

    videos.each((_, element) => {
      expect(rendered(element).attr('preload')).toBe('none')
      // Boolean attributes survive re-parsing, so assert presence, not the value.
      expect(rendered(element).attr('controls')).toBeDefined()
      expect(rendered(element).attr('playsinline')).toBeDefined()
      expect(rendered(element).attr('webkit-playsinline')).toBeDefined()
    })

    // The inline Telegram thumbnail stays in the message DOM, so nothing renders blank.
    expect($('.tgme_widget_message_video_thumb')).toHaveLength(1)
  })

  it('proxies video sources and returns nothing for posts without video', () => {
    const $ = load(`
      <div class="message">
        <div class="tgme_widget_message_video_wrap">
          <video src="https://cdn-telegram.org/video.mp4"></video>
        </div>
      </div>
    `)

    const rendered = load(getVideo($, $('.message'), { staticProxy: '/static/' }))

    expect(rendered('video').attr('src')).toBe('/static/https://cdn-telegram.org/video.mp4')

    const textOnly = load('<div class="message"><p>text only</p></div>')

    expect(getVideo(textOnly, textOnly('.message'), { staticProxy: '/static/' })).toBe('')
  })
})
