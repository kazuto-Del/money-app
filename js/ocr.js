// 写真の文字を読み取るファイル（Tesseract.js をスマホの中で動かす。写真は外に送らない）

const abs = (p) => new URL(p, document.baseURI).href;

let loading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = abs('vendor/tesseract.min.js');
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => {
      loading = null;
      reject(new Error('読み取りの部品を読み込めませんでした（初回はインターネット接続が必要です）'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('写真を開けませんでした'));
    };
    img.src = url;
  });
}

// 読み取りやすいように、大きさをそろえて白黒にし、コントラストを上げる
// iPhone の写真は大きいので、ここで縮めてメモリを節約する
export async function prepareImage(file) {
  const { img, url } = await loadImage(file);
  try {
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    const scale = Math.min(1, 1600 / Math.min(w0, h0), 3000 / Math.max(w0, h0));
    const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    // 明るさの分布から、暗い 2% と明るい 2% を基準に引き伸ばす
    const hist = new Uint32Array(256);
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const g = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
      gray[j] = g;
      hist[gray[j]]++;
    }
    const total = w * h;
    let lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += hist[lo]) < total * 0.02) lo++;
    acc = 0;
    while (hi > 0 && (acc += hist[hi]) < total * 0.02) hi--;
    const range = Math.max(1, hi - lo);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const v = ((gray[j] - lo) * 255) / range;
      px[i] = px[i + 1] = px[i + 2] = v;
    }
    ctx.putImageData(data, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// onProgress(0〜1, 説明) で進み具合を知らせる
export async function readReceiptText(file, onProgress = () => {}) {
  onProgress(0.02, '写真を準備しています');
  const canvas = await prepareImage(file);
  onProgress(0.08, '読み取りの部品を読み込んでいます');
  const Tesseract = await loadTesseract();
  const worker = await Tesseract.createWorker('jpn', 1, {
    workerPath: abs('vendor/worker.min.js'),
    corePath: abs('vendor/'),
    langPath: abs('vendor/'),
    gzip: true,
    logger: (m) => {
      if (m.status === 'recognizing text') onProgress(0.3 + m.progress * 0.68, '文字を読み取っています');
      else if (m.status && m.progress != null) onProgress(0.08 + m.progress * 0.2, '読み取りの準備をしています');
    },
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '4', preserve_interword_spaces: '1' });
    const { data } = await worker.recognize(canvas);
    onProgress(1, '完了');
    return data.text || '';
  } finally {
    // iPhone のメモリを空けるため、毎回終了させる
    await worker.terminate();
    canvas.width = canvas.height = 0;
  }
}
