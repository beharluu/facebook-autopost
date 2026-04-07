const express = require('express');
const multer = require('multer');
const sharp = require('sharp');

const app = express();
const port = process.env.PORT || 3000;

const upload = multer({ storage: multer.memoryStorage() });

const OUTPUT_W = 1080;
const OUTPUT_H = 1350;
const LOGO_SIZE = 120;
const DRAG_ZOOM = 1.18;
const TITLE_FONT_SIZE = 76; // +4px from previous 72

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseStyledText(text) {
  const segments = [];
  const regex = /\{([^}]+)\}|([^\s{}]+)/g;
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (match[1]) {
      segments.push({ text: match[1], color: '#f6c000' });
    } else if (match[2]) {
      segments.push({ text: match[2], color: '#ffffff' });
    }
  }

  return segments;
}

function wrapStyledText(text, maxCharsPerLine = 20, maxLines = 5) {
  const segments = parseStyledText(text);
  const lines = [];

  let currentLine = [];
  let currentLength = 0;

  for (const segment of segments) {
    const words = segment.text.split(/\s+/).filter(Boolean);

    for (const word of words) {
      const wordLength = word.length;
      const extraSpace = currentLength === 0 ? 0 : 1;
      const nextLength = currentLength + extraSpace + wordLength;

      if (nextLength <= maxCharsPerLine) {
        currentLine.push({ text: word, color: segment.color });
        currentLength = nextLength;
      } else {
        if (currentLine.length) lines.push(currentLine);
        currentLine = [{ text: word, color: segment.color }];
        currentLength = wordLength;
      }

      if (lines.length >= maxLines) {
        return lines.slice(0, maxLines);
      }
    }
  }

  if (currentLine.length && lines.length < maxLines) {
    lines.push(currentLine);
  }

  return lines.slice(0, maxLines);
}

function buildLineTspans(line) {
  return line
    .map((part, index) => {
      const safeText = escapeXml(part.text);
      const textWithSpace = index === 0 ? safeText : `&#160;${safeText}`;
      return `<tspan fill="${part.color}">${textWithSpace}</tspan>`;
    })
    .join('');
}

function buildOverlayAndTitleSvg({ width, height, title }) {
  const fontSize = Math.round(TITLE_FONT_SIZE * (width / OUTPUT_W));
  const lineHeight = Math.round(93 * (height / OUTPUT_H));
  const lines = wrapStyledText(title.toUpperCase(), 20, 5);

  const baselineBottomPadding = Math.round(41 * (height / OUTPUT_H));
  const lastLineBaselineY = height - baselineBottomPadding;
  const firstLineBaselineY =
    lastLineBaselineY - ((lines.length - 1) * lineHeight);

  let textSvg = '';

  lines.forEach((line, lineIndex) => {
    const y = firstLineBaselineY + lineIndex * lineHeight;

    textSvg += `
      <text
        x="${width / 2}"
        y="${y}"
        text-anchor="middle"
        xml:space="preserve"
        font-family="Impact, Arial Black, sans-serif"
        font-size="${fontSize}"
        font-weight="900"
        stroke="#000000"
        stroke-width="${Math.max(2, Math.round(4 * (width / OUTPUT_W)))}"
        paint-order="stroke"
        letter-spacing="1"
      >
        ${buildLineTspans(line)}
      </text>
    `;
  });

  return `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bottomFade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(0,0,0,0)" />
          <stop offset="25%" stop-color="rgba(0,0,0,0.15)" />
          <stop offset="55%" stop-color="rgba(0,0,0,0.55)" />
          <stop offset="100%" stop-color="rgba(0,0,0,0.97)" />
        </linearGradient>
      </defs>

      <rect
        x="0"
        y="${Math.round(height * 0.52)}"
        width="${width}"
        height="${Math.round(height * 0.48)}"
        fill="url(#bottomFade)"
      />

      ${textSvg}
    </svg>
  `;
}

async function renderBackground(backgroundBuffer, width, height, panX, panY, userZoom) {
  const meta = await sharp(backgroundBuffer).metadata();
  const srcW = meta.width || width;
  const srcH = meta.height || height;

  const safeZoom = Math.max(1, Math.min(3, Number(userZoom) || 1));
  const baseScale = Math.max(width / srcW, height / srcH);
  const scale = baseScale * DRAG_ZOOM * safeZoom;

  const coverW = Math.round(srcW * scale);
  const coverH = Math.round(srcH * scale);

  const extraX = Math.max(0, coverW - width);
  const extraY = Math.max(0, coverH - height);

  const clampedPanX = Math.min(1, Math.max(0, Number(panX)));
  const clampedPanY = Math.min(1, Math.max(0, Number(panY)));

  const extractLeft = Math.round(extraX * clampedPanX);
  const extractTop = Math.round(extraY * clampedPanY);

  return await sharp(backgroundBuffer)
    .resize(coverW, coverH, { fit: 'fill' })
    .extract({
      left: Math.min(extractLeft, Math.max(0, coverW - width)),
      top: Math.min(extractTop, Math.max(0, coverH - height)),
      width,
      height,
    })
    .png({ compressionLevel: 0 })
    .toBuffer();
}

async function generateImage(backgroundBuffer, logoBuffer, title, panX, panY, bgZoom, logoXRatio, logoYRatio) {
  const background = await renderBackground(
    backgroundBuffer,
    OUTPUT_W,
    OUTPUT_H,
    panX,
    panY,
    bgZoom
  );

  const logo = await sharp(logoBuffer)
    .resize(LOGO_SIZE, LOGO_SIZE, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 0 })
    .toBuffer();

  const overlaySvg = buildOverlayAndTitleSvg({
    width: OUTPUT_W,
    height: OUTPUT_H,
    title,
  });

  const maxLogoLeft = OUTPUT_W - LOGO_SIZE;
  const maxLogoTop = OUTPUT_H - LOGO_SIZE;

  const logoLeft = Math.round(Math.max(0, Math.min(1, Number(logoXRatio))) * maxLogoLeft);
  const logoTop = Math.round(Math.max(0, Math.min(1, Number(logoYRatio))) * maxLogoTop);

  return await sharp(background)
    .composite([
      { input: Buffer.from(overlaySvg), top: 0, left: 0 },
      { input: logo, top: logoTop, left: logoLeft },
    ])
    .png({ compressionLevel: 0 })
    .toBuffer();
}

app.get('/', (req, res) => {
  res.send(`
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Facebook Post Builder</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Arial, Helvetica, sans-serif;
      background: #111418;
      color: #fff;
      padding: 24px;
    }
    .wrap {
      max-width: 1200px;
      margin: 0 auto;
    }
    h1 {
      margin-top: 0;
      font-size: 30px;
    }
    .grid {
      display: grid;
      grid-template-columns: 380px 1fr;
      gap: 24px;
    }
    .panel {
      background: #1a1f26;
      border-radius: 18px;
      padding: 20px;
      box-shadow: 0 12px 28px rgba(0,0,0,0.25);
    }
    label {
      display: block;
      margin-bottom: 8px;
      font-size: 14px;
      color: #d8dbe1;
    }
    input, textarea, button {
      width: 100%;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid #2d3440;
      background: #101419;
      color: #fff;
      font-size: 15px;
    }
    textarea {
      min-height: 160px;
      resize: vertical;
    }
    .field {
      margin-bottom: 16px;
    }
    button {
      background: #2d6df6;
      border: none;
      font-weight: 700;
      cursor: pointer;
    }
    button:hover {
      opacity: 0.95;
    }
    .preview-area {
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .frame {
      position: relative;
      width: 432px;
      height: 540px;
      overflow: hidden;
      border-radius: 16px;
      background: #0b0c10;
      box-shadow: 0 16px 40px rgba(0,0,0,0.35);
      user-select: none;
      touch-action: none;
      display: none;
    }
    .bg-layer {
      position: absolute;
      left: 0;
      top: 0;
      will-change: transform;
      cursor: grab;
    }
    .bg-layer.dragging {
      cursor: grabbing;
    }
    .overlay-svg {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }
    .logo-layer {
      position: absolute;
      width: 48px;
      height: 48px;
      object-fit: contain;
      cursor: grab;
      z-index: 5;
      will-change: transform;
    }
    .logo-layer.dragging {
      cursor: grabbing;
    }
    .preview-hint {
      margin-top: 14px;
      color: #a7b0bd;
      font-size: 14px;
      text-align: center;
      line-height: 1.5;
    }
    .download-link {
      display: none;
      text-decoration: none;
      background: #16a34a;
      color: white;
      padding: 12px 16px;
      border-radius: 12px;
      font-weight: 700;
      margin-top: 12px;
      display: inline-block;
    }
    .status {
      margin-top: 12px;
      color: #f6c000;
      min-height: 20px;
    }
    @media (max-width: 900px) {
      .grid { grid-template-columns: 1fr; }
      .frame {
        width: 324px;
        height: 405px;
      }
      .logo-layer {
        width: 36px;
        height: 36px;
      }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Facebook Post Builder</h1>

    <div class="grid">
      <div class="panel">
        <form id="postForm">
          <div class="field">
            <label>Background Photo</label>
            <input id="backgroundInput" type="file" name="background" accept="image/*" required />
          </div>

          <div class="field">
            <label>Your Logo</label>
            <input id="logoInput" type="file" name="logo" accept="image/*" required />
          </div>

          <div class="field">
            <label>Dynamic Title</label>
            <textarea
              id="titleInput"
              name="title"
              placeholder="Example: This is normal {this part is yellow} and this is normal"
              required
            ></textarea>
          </div>

          <button type="submit">Preview</button>
          <a id="downloadBtn" class="download-link" href="#">Download PNG</a>

          <div class="status" id="status"></div>
        </form>
      </div>

      <div class="panel preview-area">
        <div id="frame" class="frame">
          <img id="bgLayer" class="bg-layer" alt="">
          <img id="overlaySvg" class="overlay-svg" alt="">
          <img id="logoLayer" class="logo-layer" alt="">
        </div>
        <div class="preview-hint">
          Drag background to crop.<br>
          Use mouse wheel on background to zoom in/out.<br>
          Drag logo anywhere you want.<br>
          Download keeps the same layout as preview.
        </div>
      </div>
    </div>
  </div>

  <script>
    const OUTPUT_W = 1080;
    const OUTPUT_H = 1350;
    const LOGO_SIZE = 120;
    const DRAG_ZOOM = 1.18;
    const TITLE_FONT_SIZE = 76;

    const frame = document.getElementById('frame');
    const backgroundInput = document.getElementById('backgroundInput');
    const logoInput = document.getElementById('logoInput');
    const titleInput = document.getElementById('titleInput');
    const form = document.getElementById('postForm');
    const bgLayer = document.getElementById('bgLayer');
    const overlaySvg = document.getElementById('overlaySvg');
    const logoLayer = document.getElementById('logoLayer');
    const downloadBtn = document.getElementById('downloadBtn');
    const status = document.getElementById('status');

    let bgObjectUrl = null;
    let logoObjectUrl = null;
    let overlayObjectUrl = null;

    let frameW = 432;
    let frameH = 540;

    let bgNaturalW = 0;
    let bgNaturalH = 0;
    let bgCoverW = 0;
    let bgCoverH = 0;
    let bgOffsetX = 0;
    let bgOffsetY = 0;
    let bgMinLeft = 0;
    let bgMinTop = 0;
    let panX = 0.5;
    let panY = 0.5;
    let bgZoom = 1;

    let logoLeft = 4;
    let logoTop = 4;
    let logoSizePreview = 48;
    let logoXRatio = 10 / (OUTPUT_W - LOGO_SIZE);
    let logoYRatio = 10 / (OUTPUT_H - LOGO_SIZE);

    let dragMode = null;
    let startX = 0;
    let startY = 0;
    let startBgOffsetX = 0;
    let startBgOffsetY = 0;
    let startLogoLeft = 0;
    let startLogoTop = 0;

    function escapeXml(str = '') {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    }

    function parseStyledText(text) {
      const segments = [];
      const regex = /\\{([^}]+)\\}|([^\\s{}]+)/g;
      let match;

      while ((match = regex.exec(text)) !== null) {
        if (match[1]) {
          segments.push({ text: match[1], color: '#f6c000' });
        } else if (match[2]) {
          segments.push({ text: match[2], color: '#ffffff' });
        }
      }

      return segments;
    }

    function wrapStyledText(text, maxCharsPerLine = 20, maxLines = 5) {
      const segments = parseStyledText(text);
      const lines = [];
      let currentLine = [];
      let currentLength = 0;

      for (const segment of segments) {
        const words = segment.text.split(/\\s+/).filter(Boolean);

        for (const word of words) {
          const wordLength = word.length;
          const extraSpace = currentLength === 0 ? 0 : 1;
          const nextLength = currentLength + extraSpace + wordLength;

          if (nextLength <= maxCharsPerLine) {
            currentLine.push({ text: word, color: segment.color });
            currentLength = nextLength;
          } else {
            if (currentLine.length) lines.push(currentLine);
            currentLine = [{ text: word, color: segment.color }];
            currentLength = wordLength;
          }

          if (lines.length >= maxLines) return lines.slice(0, maxLines);
        }
      }

      if (currentLine.length && lines.length < maxLines) {
        lines.push(currentLine);
      }

      return lines.slice(0, maxLines);
    }

    function buildLineTspans(line) {
      return line
        .map((part, index) => {
          const safeText = escapeXml(part.text);
          const textWithSpace = index === 0 ? safeText : '&#160;' + safeText;
          return '<tspan fill="' + part.color + '">' + textWithSpace + '</tspan>';
        })
        .join('');
    }

    function buildOverlayAndTitleSvg(width, height, title) {
      const fontSize = Math.round(TITLE_FONT_SIZE * (width / OUTPUT_W));
      const lineHeight = Math.round(93 * (height / OUTPUT_H));
      const lines = wrapStyledText(title.toUpperCase(), 20, 5);

      const baselineBottomPadding = Math.round(41 * (height / OUTPUT_H));
      const lastLineBaselineY = height - baselineBottomPadding;
      const firstLineBaselineY =
        lastLineBaselineY - ((lines.length - 1) * lineHeight);

      let textSvg = '';

      lines.forEach((line, lineIndex) => {
        const y = firstLineBaselineY + lineIndex * lineHeight;

        textSvg += \`
          <text
            x="\${width / 2}"
            y="\${y}"
            text-anchor="middle"
            xml:space="preserve"
            font-family="Impact, Arial Black, sans-serif"
            font-size="\${fontSize}"
            font-weight="900"
            stroke="#000000"
            stroke-width="\${Math.max(2, Math.round(4 * (width / OUTPUT_W)))}"
            paint-order="stroke"
            letter-spacing="1"
          >
            \${buildLineTspans(line)}
          </text>
        \`;
      });

      return \`
        <svg width="\${width}" height="\${height}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="bottomFade" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="rgba(0,0,0,0)" />
              <stop offset="25%" stop-color="rgba(0,0,0,0.15)" />
              <stop offset="55%" stop-color="rgba(0,0,0,0.55)" />
              <stop offset="100%" stop-color="rgba(0,0,0,0.97)" />
            </linearGradient>
          </defs>

          <rect
            x="0"
            y="\${Math.round(height * 0.52)}"
            width="\${width}"
            height="\${Math.round(height * 0.48)}"
            fill="url(#bottomFade)"
          />

          \${textSvg}
        </svg>
      \`;
    }

    function loadImageDimensions(file) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);

        img.onload = () => {
          resolve({
            width: img.naturalWidth,
            height: img.naturalHeight,
            url
          });
        };

        img.onerror = reject;
        img.src = url;
      });
    }

    function syncFrameSize() {
      frameW = frame.clientWidth;
      frameH = frame.clientHeight;
      logoSizePreview = Math.round(LOGO_SIZE * (frameW / OUTPUT_W));
    }

    function updateBackgroundGeometry() {
      syncFrameSize();

      const baseScale = Math.max(frameW / bgNaturalW, frameH / bgNaturalH);
      const scale = baseScale * DRAG_ZOOM * bgZoom;

      bgCoverW = bgNaturalW * scale;
      bgCoverH = bgNaturalH * scale;

      bgMinLeft = Math.min(0, frameW - bgCoverW);
      bgMinTop = Math.min(0, frameH - bgCoverH);

      const extraX = Math.max(0, bgCoverW - frameW);
      const extraY = Math.max(0, bgCoverH - frameH);

      bgOffsetX = extraX === 0 ? (frameW - bgCoverW) / 2 : -(panX * extraX);
      bgOffsetY = extraY === 0 ? (frameH - bgCoverH) / 2 : -(panY * extraY);

      applyBackgroundPosition();
    }

    function applyBackgroundPosition() {
      const maxLeft = bgCoverW <= frameW ? (frameW - bgCoverW) / 2 : 0;
      const minLeft = bgCoverW <= frameW ? maxLeft : bgMinLeft;
      bgOffsetX = Math.max(minLeft, Math.min(maxLeft, bgOffsetX));

      const maxTop = bgCoverH <= frameH ? (frameH - bgCoverH) / 2 : 0;
      const minTop = bgCoverH <= frameH ? maxTop : bgMinTop;
      bgOffsetY = Math.max(minTop, Math.min(maxTop, bgOffsetY));

      bgLayer.style.width = bgCoverW + 'px';
      bgLayer.style.height = bgCoverH + 'px';
      bgLayer.style.transform = 'translate(' + bgOffsetX + 'px,' + bgOffsetY + 'px)';

      const extraX = Math.max(0, bgCoverW - frameW);
      const extraY = Math.max(0, bgCoverH - frameH);

      panX = extraX === 0 ? 0.5 : Math.max(0, Math.min(1, (-bgOffsetX) / extraX));
      panY = extraY === 0 ? 0.5 : Math.max(0, Math.min(1, (-bgOffsetY) / extraY));
    }

    function applyLogoPosition() {
      const maxLeft = Math.max(0, frameW - logoSizePreview);
      const maxTop = Math.max(0, frameH - logoSizePreview);

      logoLeft = Math.max(0, Math.min(maxLeft, logoLeft));
      logoTop = Math.max(0, Math.min(maxTop, logoTop));

      logoLayer.style.width = logoSizePreview + 'px';
      logoLayer.style.height = logoSizePreview + 'px';
      logoLayer.style.left = logoLeft + 'px';
      logoLayer.style.top = logoTop + 'px';

      logoXRatio = maxLeft === 0 ? 0 : logoLeft / maxLeft;
      logoYRatio = maxTop === 0 ? 0 : logoTop / maxTop;
    }

    function setInitialLogoPosition() {
      syncFrameSize();
      const scale = frameW / OUTPUT_W;
      logoLeft = Math.round(10 * scale);
      logoTop = Math.round(10 * scale);
      applyLogoPosition();
    }

    function renderOverlayPreview() {
      const svg = buildOverlayAndTitleSvg(frameW, frameH, titleInput.value || '');
      if (overlayObjectUrl) URL.revokeObjectURL(overlayObjectUrl);
      overlayObjectUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      overlaySvg.src = overlayObjectUrl;
    }

    async function handlePreview() {
      const bgFile = backgroundInput.files[0];
      const logoFile = logoInput.files[0];
      const title = titleInput.value.trim();

      if (!bgFile || !logoFile || !title) {
        status.textContent = 'Please add background, logo and title.';
        return;
      }

      status.textContent = 'Preparing preview...';

      try {
        if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
        if (logoObjectUrl) URL.revokeObjectURL(logoObjectUrl);

        const bgData = await loadImageDimensions(bgFile);
        const logoData = await loadImageDimensions(logoFile);

        bgNaturalW = bgData.width;
        bgNaturalH = bgData.height;
        bgObjectUrl = bgData.url;
        logoObjectUrl = logoData.url;

        bgLayer.src = bgObjectUrl;
        logoLayer.src = logoObjectUrl;

        frame.style.display = 'block';
        bgZoom = 1;
        panX = 0.5;
        panY = 0.5;

        updateBackgroundGeometry();
        setInitialLogoPosition();
        renderOverlayPreview();

        downloadBtn.style.display = 'inline-block';
        status.textContent = 'Preview ready. Drag background/logo or use wheel to zoom background.';
      } catch (err) {
        status.textContent = 'Error: ' + err.message;
      }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await handlePreview();
    });

    titleInput.addEventListener('input', () => {
      if (frame.style.display === 'block') {
        renderOverlayPreview();
      }
    });

    function startDrag(mode, clientX, clientY) {
      dragMode = mode;
      startX = clientX;
      startY = clientY;
      startBgOffsetX = bgOffsetX;
      startBgOffsetY = bgOffsetY;
      startLogoLeft = logoLeft;
      startLogoTop = logoTop;

      if (mode === 'bg') bgLayer.classList.add('dragging');
      if (mode === 'logo') logoLayer.classList.add('dragging');
    }

    function moveDrag(clientX, clientY) {
      if (!dragMode) return;

      const dx = clientX - startX;
      const dy = clientY - startY;

      if (dragMode === 'bg') {
        bgOffsetX = startBgOffsetX + dx;
        bgOffsetY = startBgOffsetY + dy;
        applyBackgroundPosition();
      }

      if (dragMode === 'logo') {
        logoLeft = startLogoLeft + dx;
        logoTop = startLogoTop + dy;
        applyLogoPosition();
      }
    }

    function endDrag() {
      dragMode = null;
      bgLayer.classList.remove('dragging');
      logoLayer.classList.remove('dragging');
    }

    bgLayer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startDrag('bg', e.clientX, e.clientY);
    });

    logoLayer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startDrag('logo', e.clientX, e.clientY);
    });

    frame.addEventListener('wheel', (e) => {
      if (frame.style.display !== 'block') return;
      e.preventDefault();

      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      bgZoom = Math.max(1, Math.min(3, bgZoom + delta));
      updateBackgroundGeometry();
    }, { passive: false });

    window.addEventListener('mousemove', (e) => {
      moveDrag(e.clientX, e.clientY);
    });

    window.addEventListener('mouseup', endDrag);

    bgLayer.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      startDrag('bg', t.clientX, t.clientY);
    }, { passive: true });

    logoLayer.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      startDrag('logo', t.clientX, t.clientY);
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (!dragMode) return;
      const t = e.touches[0];
      moveDrag(t.clientX, t.clientY);
    }, { passive: true });

    window.addEventListener('touchend', endDrag);

    window.addEventListener('resize', () => {
      if (frame.style.display === 'block') {
        updateBackgroundGeometry();
        applyLogoPosition();
        renderOverlayPreview();
      }
    });

    downloadBtn.addEventListener('click', async (e) => {
      e.preventDefault();

      const bgFile = backgroundInput.files[0];
      const logoFile = logoInput.files[0];
      const title = titleInput.value.trim();

      if (!bgFile || !logoFile || !title) {
        status.textContent = 'Please add background, logo and title.';
        return;
      }

      status.textContent = 'Generating PNG...';

      try {
        const fd = new FormData();
        fd.append('background', bgFile);
        fd.append('logo', logoFile);
        fd.append('title', title);
        fd.append('panX', String(panX));
        fd.append('panY', String(panY));
        fd.append('bgZoom', String(bgZoom));
        fd.append('logoXRatio', String(logoXRatio));
        fd.append('logoYRatio', String(logoYRatio));

        const response = await fetch('/download', {
          method: 'POST',
          body: fd,
        });

        if (!response.ok) {
          const text = await response.text();
          throw new Error(text || 'Failed to generate image');
        }

        const blob = await response.blob();
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = 'facebook-post.png';
        document.body.appendChild(a);
        a.click();
        a.remove();

        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.textContent = 'Downloaded.';
      } catch (err) {
        status.textContent = 'Error: ' + err.message;
      }
    });
  </script>
</body>
</html>
  `);
});

app.post(
  '/download',
  upload.fields([
    { name: 'background', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      const backgroundFile = req.files?.background?.[0];
      const logoFile = req.files?.logo?.[0];
      const title = String(req.body.title || '').trim();
      const panX = Number(req.body.panX ?? 0.5);
      const panY = Number(req.body.panY ?? 0.5);
      const bgZoom = Number(req.body.bgZoom ?? 1);
      const logoXRatio = Number(req.body.logoXRatio ?? 0);
      const logoYRatio = Number(req.body.logoYRatio ?? 0);

      if (!backgroundFile) {
        return res.status(400).send('Background image is required.');
      }

      if (!logoFile) {
        return res.status(400).send('Logo is required.');
      }

      if (!title) {
        return res.status(400).send('Title is required.');
      }

      const output = await generateImage(
        backgroundFile.buffer,
        logoFile.buffer,
        title,
        panX,
        panY,
        bgZoom,
        logoXRatio,
        logoYRatio
      );

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', 'attachment; filename="facebook-post.png"');
      res.send(output);
    } catch (error) {
      console.error(error);
      res.status(500).send('Error generating image: ' + error.message);
    }
  }
);

app.listen(port, () => {
  console.log('Facebook Post Builder running at http://localhost:' + port);
});