// 听写用的真人感录音：直接放小花园提前录好的慢速录音（微软 Ava，-20% 语速）。
// 花园和 Words 都发布在同一个网站下，所以不用再存一份；有一句取不到就整段交给系统声音。
// 拆句和文件名规则必须和花园的 src/ui/enAudioKey.ts 一致。

/** 花园录音的目录。花园换语速时会换目录名（scripts/en-audio.ts 的 DIR），这里要跟着改 */
export const CLIP_BASE = '/Yoyo-s_Garden/audio/en/s20/';
/** 没有录音、改用系统声音时的语速，和花园一样 */
export const DICTATION_RATE = 0.8;

const GAP_SECONDS = 0.35;
const LOAD_TIMEOUT_MS = 5000;
const RESUME_TIMEOUT_MS = 400;
// 不能用 yoyo-words- 开头，否则 Words 每次升级都会把录音清掉
const CLIP_CACHE = 'yoyo-dictation-audio';

/** 听写时读的内容：有例句就“词. 例句 词.”，分清 there / their 这样的同音词 */
export function dictationText(item) {
  return item.sentence ? `${item.word}. ${item.sentence} ${item.word}.` : item.word;
}

/** 按句号、问号、感叹号拆句 */
export function audioChunks(text) {
  return String(text ?? '')
    .replace(/_{2,}/g, ' blank ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => /[a-z]/i.test(s));
}

function normChunk(chunk) {
  return chunk
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.,;:]+$/, '')
    .trim()
    .toLowerCase();
}

/** FNV-1a 32 位，8 位十六进制做文件名 */
export function audioKey(chunk) {
  const s = normChunk(chunk);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function clipUrls(text) {
  return audioChunks(text).map((chunk) => `${CLIP_BASE}${audioKey(chunk)}.mp3`);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * 录音播放器。
 * @param {(text: string) => void} fallback 用系统声音读整段
 * @param {() => void} stopFallback 停掉系统声音（包括它还没执行的重试），免得和录音叠在一起
 */
export function createClipPlayer(fallback, stopFallback = () => {}) {
  const files = new Map(); // url → Promise<ArrayBuffer>
  const missing = new Set(); // 确定没录过的（404），之后直接用系统声音
  let ctx = null;
  let playing = [];
  let token = 0;

  async function download(url) {
    // 花园听过的、以前听写过的都在本机缓存里，离线也能放
    const cached = await globalThis.caches?.match(url).catch(() => undefined);
    if (cached?.ok) return cached.arrayBuffer();
    const response = await fetch(url);
    if (!response.ok) {
      if (response.status === 404) missing.add(url);
      throw new Error(String(response.status));
    }
    const copy = response.clone();
    globalThis.caches?.open(CLIP_CACHE).then((cache) => cache.put(url, copy)).catch(() => {});
    return response.arrayBuffer();
  }

  function load(url) {
    if (!files.has(url)) {
      const file = withTimeout(download(url), LOAD_TIMEOUT_MS);
      file.catch(() => files.delete(url)); // 失败的不留，下次重新取
      files.set(url, file);
    }
    return files.get(url);
  }

  // iPad 只认点按里的唤醒，所以要在点按的处理函数里同步调用
  function wake() {
    const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!ctx || ctx.state === 'closed') ctx = new AudioContextClass();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  }

  async function isRunning(context) {
    const startedAt = context.currentTime;
    const deadline = Date.now() + RESUME_TIMEOUT_MS;
    const ok = () => context.state === 'running' && context.currentTime > startedAt;
    while (!ok() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    return ok();
  }

  // 锁屏、来电后旧的网页音频可能再也唤不醒：关掉换一个新的再试一次
  async function readyContext() {
    const current = wake();
    if (!current) return null;
    if (await isRunning(current)) return current;
    if (ctx === current) {
      current.close().catch(() => {});
      ctx = null;
    }
    const fresh = wake();
    return fresh && await isRunning(fresh) ? fresh : null;
  }

  function stop() {
    token += 1;
    for (const source of playing) {
      try { source.stop(); } catch { /* 已经停了 */ }
    }
    playing = [];
  }

  function speak(text) {
    stop();
    const urls = clipUrls(text);
    if (!urls.length || urls.some((url) => missing.has(url))) return fallback(text);
    const mine = token;
    try {
      if (!wake()) return fallback(text);
    } catch {
      return fallback(text);
    }
    stopFallback();
    // iPad 开着静音键时网页音频默认不出声，设成 playback 才听得到
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* 老系统没有 */ }
    return (async () => {
      try {
        const [context, buffers] = await Promise.all([readyContext(), Promise.all(urls.map(load))]);
        if (mine !== token) return;
        if (!context) throw new Error('audio not running');
        // decodeAudioData 会清空传进去的数据，所以每次给一份副本
        const clips = await withTimeout(
          Promise.all(buffers.map((buffer) => context.decodeAudioData(buffer.slice(0)))),
          LOAD_TIMEOUT_MS,
        );
        if (mine !== token) return;
        let at = context.currentTime + 0.03;
        for (const clip of clips) {
          const source = context.createBufferSource();
          source.buffer = clip;
          source.connect(context.destination);
          source.start(at);
          playing.push(source);
          at += clip.duration + GAP_SECONDS;
        }
      } catch {
        // 不能点了没反应：这一次改用系统声音
        if (mine === token) {
          stop();
          fallback(text);
        }
      }
    })();
  }

  return {
    speak,
    stop() {
      stop();
      stopFallback();
    },
    /** 提前下载今天要读的，点“开始”就能马上听到 */
    preload(texts) {
      for (const url of new Set(texts.flatMap(clipUrls))) load(url).catch(() => {});
    },
  };
}
