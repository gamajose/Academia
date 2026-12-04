(function () {
  const DIRECT_VIDEO_EXTENSIONS = /\.(?:mp4|webm|ogv|ogg|mov|m4v)(?:[?#].*)?$/i;
  const DIRECT_GIF_EXTENSIONS = /\.gif(?:[?#].*)?$/i;
  const DRIVE_PROXY_VIDEO_PATTERN = /^\/api\/training\/drive-media\/[A-Za-z0-9_-]{15,80}(?:\.(?:mp4|webm|ogv|ogg|mov|m4v))?$/i;

  function extractGoogleDriveId(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
      const url = new URL(text, window.location.href);
      const host = url.hostname.toLowerCase();
      if (host === 'drive.google.com' || host === 'docs.google.com') {
        const match = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{15,80})/);
        if (match) return match[1];
        const queryId = url.searchParams.get('id');
        if (queryId && /^[A-Za-z0-9_-]{15,80}$/.test(queryId)) return queryId;
      }
      if (host === 'drive.usercontent.google.com') {
        const queryId = url.searchParams.get('id');
        if (queryId && /^[A-Za-z0-9_-]{15,80}$/.test(queryId)) return queryId;
      }
    } catch (_) {
      return '';
    }
    return '';
  }

  function resolveVideoUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (DRIVE_PROXY_VIDEO_PATTERN.test(text)) return text;
    const driveId = extractGoogleDriveId(text);
    if (driveId) return `/api/training/drive-media/${driveId}.mp4`;
    return text;
  }

  function isDirectVideoUrl(value) {
    const text = String(value || '').trim();
    if (!text) return false;
    if (DRIVE_PROXY_VIDEO_PATTERN.test(text)) return true;
    if (text.startsWith('/uploads/')) return DIRECT_VIDEO_EXTENSIONS.test(text);
    if (extractGoogleDriveId(text)) return true;
    try {
      const url = new URL(text, window.location.href);
      return ['http:', 'https:'].includes(url.protocol) && (DIRECT_VIDEO_EXTENSIONS.test(url.pathname) || DRIVE_PROXY_VIDEO_PATTERN.test(url.pathname));
    } catch (_) {
      return false;
    }
  }

  function isDirectGifUrl(value) {
    const text = String(value || '').trim();
    if (!text) return false;
    if (text.startsWith('/uploads/')) return DIRECT_GIF_EXTENSIONS.test(text);
    try {
      const url = new URL(text, window.location.href);
      return ['http:', 'https:'].includes(url.protocol) && DIRECT_GIF_EXTENSIONS.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function youtubeId(value) {
    try {
      const url = new URL(String(value || '').trim());
      if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('/')[0] || '';
      if (url.hostname.endsWith('youtube.com')) return url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).pop() || '';
    } catch (_) { return ''; }
    return '';
  }

  function buildYoutubeEmbed(url) {
    const iframe = document.createElement('iframe');
    iframe.className = 'exercise-youtube-preview';
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId(url))}`;
    iframe.title = 'Demonstração do exercício';
    iframe.loading = 'lazy';
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.allowFullscreen = true;
    return iframe;
  }

  function buildVideo(url, showControls = false) {
    const video = document.createElement('video');
    video.className = 'exercise-video-preview';
    video.autoplay = true;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'metadata';
    if (showControls) video.controls = true;
    video.setAttribute('aria-label', 'Demonstração do exercício');
    video.src = url;
    video.addEventListener('loadedmetadata', () => video.play().catch(() => {}), { once: true });
    return video;
  }

  function buildGif(url) {
    const image = document.createElement('img');
    image.className = 'exercise-gif-preview';
    image.alt = 'Demonstração animada do exercício';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = url;
    return image;
  }

  function appendMediaPreview(container, url, options = {}) {
    if (!container || !url) return;
    const text = String(url).trim();
    container.replaceChildren();
    if (isDirectGifUrl(text)) {
      const image = buildGif(text);
      const fallback = document.createElement('a');
      fallback.className = 'mini-button secondary';
      fallback.href = text;
      fallback.target = '_blank';
      fallback.rel = 'noopener noreferrer';
      fallback.textContent = 'Abrir demonstração';
      fallback.hidden = true;
      image.addEventListener('error', () => { image.hidden = true; fallback.hidden = false; });
      container.append(image, fallback);
      return;
    }
    if (isDirectVideoUrl(text)) {
      const resolvedUrl = resolveVideoUrl(text);
      const showControls = Boolean(options && options.controls);
      const video = buildVideo(resolvedUrl, showControls);
      const fallback = document.createElement('a');
      fallback.className = 'mini-button secondary';
      fallback.href = resolvedUrl;
      fallback.target = '_blank';
      fallback.rel = 'noopener noreferrer';
      fallback.textContent = 'Abrir demonstração';
      fallback.hidden = true;
      video.addEventListener('error', () => { video.hidden = true; fallback.hidden = false; });
      container.append(video, fallback);
      return;
    }
    if (youtubeId(text)) {
      container.appendChild(buildYoutubeEmbed(text));
      return;
    }

    const link = document.createElement('a');
    link.className = 'mini-button secondary';
    link.href = text;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Abrir demonstração na internet';
    container.appendChild(link);
  }

  window.AcademiaTrainingMedia = { isDirectVideoUrl, isDirectGifUrl, extractGoogleDriveId, resolveVideoUrl, youtubeId, appendMediaPreview, appendVideoPreview: appendMediaPreview, buildVideo, buildGif, buildYoutubeEmbed };
})();
