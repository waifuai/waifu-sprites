/**
 * waifu.js: dashboard frontend for the waifu-sprites plugin.
 *
 * A single hand-written IIFE (no build step, reviewer-readable source). It
 * registers a dashboard tab that hosts the sprite player, manual state and
 * emotion controls, and plugin settings.
 *
 * The player is the two-stacked-videos crossfade design: the next clip loads
 * in the hidden element and only swaps in once it can play, so a clip still
 * downloading never shows a blank frame. Emotions play the detected clip
 * directly — the sprite's appearance always matches the reported state.
 *
 * Two renderers share this tab, the overlay, and the state feed:
 * "sprites" (the video player above) and "live2d" (a pinned-CDN PixiJS
 * Live2D model in a sandboxed iframe, see renderer.js / assets.json).
 * The renderer setting picks one; both are driven by the same /status
 * poll, so switching renderer needs no backend or hook changes.
 *
 * Clips come from a pinned commit of the sprite set hosted on jsDelivr by
 * default; clips placed in the plugin's videos/ (or docs/videos/) directory
 * are served by the plugin backend and can be used instead via the
 * video_source setting. Each clip is downloaded at most once per session
 * (blob cache) and only one download is ever in flight — a new request
 * supersedes the previous one. The only third-party network traffic is the
 * clip CDN (sprites mode) or the pinned Live2D scripts/models/thumbnails
 * (live2d mode), and the session token is never sent to either. There is
 * no telemetry.
 */
(function () {
  'use strict';

  var SDK = window.__HERMES_PLUGIN_SDK__;
  var PLUGINS = window.__HERMES_PLUGINS__;
  if (!SDK || !PLUGINS || !SDK.React) {
    console.warn('waifu-sprites: dashboard SDK not present; plugin not registered');
    return;
  }
  var React = SDK.React;
  var h = React.createElement;

  var API = '/api/plugins/waifu-sprites';

  // Pinned jsDelivr commit of the sprite clip set.
  var CDN_BASE = 'https://cdn.jsdelivr.net/gh/waifuai/waifuai.github.io@bfad073b3eec84f12d2d04c98de065e746ff7da2/waifu-sprites/videos/';

  // Directory this script was served from; the Live2D renderer page and its
  // assets.json catalog sit beside waifu.js in dashboard/.
  var ASSET_BASE = (function () {
    try {
      if (document.currentScript && document.currentScript.src) {
        return new URL('./', document.currentScript.src).href;
      }
    } catch (e) { /* fall through to the API mount */ }
    return API + '/';
  }());

  // ── States and emotions ──────────────────────────────────────────
  // Clips are numbered: 1..12 for states, e1..e12 for emotions, most with
  // one or two alternates (N-1.mp4, N-2.mp4).

  var STATE_NUM = {
    idle: 1, listening: 2, speaking: 3, thinking: 4, typing: 5, searching: 6,
    calculating: 7, fixing: 8, success: 9, error: 10, alert: 11, sleeping: 12,
  };

  var EMOTION_NUM = {
    happy: 1, funny: 2, empathetic: 3, curious: 4, confused: 5, amazed: 6,
    sorry: 7, found_it: 8, annoyed: 9, overwhelmed: 10, planning: 11, love: 12,
  };

  // Backend emotions arrive as e-keys; labels use the sprite set's vocabulary.
  var EMOTION_BY_KEY = {};
  Object.keys(EMOTION_NUM).forEach(function (name) {
    EMOTION_BY_KEY['e' + EMOTION_NUM[name]] = name;
  });

  function stateLabel(name) {
    return name.charAt(0).toUpperCase() + name.slice(1);
  }

  function emotionLabel(name) {
    return name === 'found_it' ? 'Found it' : name.charAt(0).toUpperCase() + name.slice(1);
  }

  // Clips with a second alternate (most have one: N.mp4 and N-1.mp4).
  var EXTRA_VARIANTS = { '4': ['4-2'], 'e2': ['e2-2'] };

  function variantsOf(base) {
    return [base, base + '-1'].concat(EXTRA_VARIANTS[base] || []);
  }

  // ── Player ───────────────────────────────────────────────────────
  // Imperative player engine. The two <video> elements live in whichever
  // container is active (the tab or the floating overlay); moving them between
  // containers keeps playback running across layout switches.

  function createPlayer(onChange) {
    var videos = [];
    var front = 0;
    var lastClip = '';
    var loadToken = 0;
    var current = { kind: 'state', name: 'idle', label: 'Idle' };
    var container = null;
    var source = 'cdn'; // 'cdn' | 'local'
    var destroyed = false;

    // Each clip is fetched once per session and reused as a blob URL.
    var clipCache = new Map(); // clip name -> object URL
    var CACHE_LIMIT = 40;
    var inflight = null; // { abort() } for the single in-flight download

    for (var i = 0; i < 2; i++) {
      var v = document.createElement('video');
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.className = 'waifu-sprites-video';
      videos.push(v);
    }
    videos[0].className = 'waifu-sprites-video waifu-sprites-front';

    // The backend serves by state/emotion key ('4', 'e4'), not by filename.
    function clipKey(clip) {
      return clip.replace(/-\d+$/, '');
    }

    function clipUrl(clip) {
      return source === 'local'
        ? API + '/video/' + clipKey(clip)
        : CDN_BASE + clip + '.mp4';
    }

    function cachePut(clip, url) {
      clipCache.set(clip, url);
      if (clipCache.size > CACHE_LIMIT) {
        var oldest = clipCache.keys().next().value;
        var oldUrl = clipCache.get(oldest);
        clipCache.delete(oldest);
        URL.revokeObjectURL(oldUrl);
      }
    }

    // Resolve a clip to a playable URL, then hand it to onReady. Downloads
    // run one at a time: a newer request aborts the older one. Same-origin
    // (backend) URLs carry the session token; the CDN never sees it.
    function resolveClip(clip, token, onReady, onError) {
      if (destroyed) return;
      var cached = clipCache.get(clip);
      if (cached) {
        onReady(cached);
        return;
      }
      if (inflight) {
        inflight.abort();
        inflight = null;
      }
      var url = clipUrl(clip);
      var headers = {};
      if (url.charAt(0) === '/' && window.__HERMES_SESSION_TOKEN__) {
        headers['X-Hermes-Session-Token'] = window.__HERMES_SESSION_TOKEN__;
      }
      var controller = new AbortController();
      inflight = { controller: controller };
      fetch(url, { signal: controller.signal, credentials: 'same-origin', headers: headers })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        })
        .then(function (blob) {
          if (inflight && inflight.controller === controller) inflight = null;
          if (destroyed || token !== loadToken) return;
          var objectUrl = URL.createObjectURL(blob);
          cachePut(clip, objectUrl);
          onReady(objectUrl);
        })
        .catch(function () {
          if (inflight && inflight.controller === controller) inflight = null;
          if (!destroyed && token === loadToken) onError();
        });
    }

    function play(clip, label) {
      if (destroyed) return;
      lastClip = clip;
      current.label = label;
      onChange(current);
      if (!container) return;

      var token = ++loadToken;
      resolveClip(clip, token, function (url) {
        if (token !== loadToken || destroyed) return;
        var next = videos[1 - front];
        var shown = videos[front];
        next.oncanplay = function () {
          if (token !== loadToken) return;
          next.oncanplay = null;
          var p = next.play();
          if (p) p.then(function () {
            if (token !== loadToken) return;
            next.classList.add('waifu-sprites-front');
            shown.classList.remove('waifu-sprites-front');
            front = 1 - front;
            setTimeout(function () {
              if (token === loadToken) shown.pause();
            }, 300);
          }).catch(function () { /* autoplay retry happens on first pointer event */ });
        };
        next.src = url;
      }, function () {
        if (token !== loadToken) return;
        // Fall back to the plain clip if an alternate fails, then to CDN.
        var plain = clip.replace(/-\d+$/, '');
        if (plain !== clip) {
          play(plain, label);
        } else if (source !== 'cdn') {
          source = 'cdn';
          play(plain, label);
        }
      });
    }

    function chooseClip(base) {
      var options = variantsOf(base).filter(function (v) { return v !== lastClip; });
      if (!options.length) options = variantsOf(base);
      return options[Math.floor(Math.random() * options.length)];
    }

    function setState(name) {
      if (!STATE_NUM[name]) return;
      current = { kind: 'state', name: name, label: stateLabel(name) };
      play(chooseClip(String(STATE_NUM[name])), stateLabel(name));
    }

    // Arrives as an e-key ('e4'); the matching clip plays directly.
    function setEmotion(key) {
      var name = EMOTION_BY_KEY[key];
      if (!name) return false;
      current = { kind: 'emotion', name: name, label: emotionLabel(name) };
      play(chooseClip('e' + EMOTION_NUM[name]), emotionLabel(name));
      return true;
    }

    // Some browsers wait for a gesture before autoplaying muted video.
    function unlock() {
      var v = videos[front];
      if (v && v.paused) v.play().catch(function () {});
    }
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      document.addEventListener(ev, unlock, { once: true, passive: true });
    });

    return {
      mount: function (el) {
        container = el;
        if (!el.contains(videos[front])) {
          el.appendChild(videos[front]);
          el.appendChild(videos[1 - front]);
        }
      },
      unmount: function () {
        container = null;
        videos.forEach(function (v) {
          if (v.parentNode) v.parentNode.removeChild(v);
        });
      },
      setSource: function (s) {
        source = s === 'local' ? 'local' : 'cdn';
        // Replay the current clip through the new source.
        if (current.kind === 'emotion') setEmotion('e' + EMOTION_NUM[current.name]);
        else setState(current.name);
      },
      setState: setState,
      setEmotion: setEmotion,
      current: function () { return current; },
      pause: function () { videos.forEach(function (v) { v.pause(); }); },
      destroy: function () {
        destroyed = true;
        if (inflight) {
          inflight.controller.abort();
          inflight = null;
        }
        videos.forEach(function (v) { v.pause(); v.removeAttribute('src'); v.load(); });
        clipCache.forEach(function (url) { URL.revokeObjectURL(url); });
        clipCache.clear();
      },
    };
  }

  // ── Live2D renderer ──────────────────────────────────────────────
  // Alternative display engine with the same input as the video player:
  // setActivity(state, emotionKey) from the /status poll. The character
  // itself renders in renderer.html inside a sandboxed (allow-scripts
  // only), opaque-origin iframe; this host page never loads third-party
  // scripts and only allowlisted visual enums cross into the iframe.
  // Sprites states/emotions are mapped onto the renderer's vocabulary
  // (calculating/fixing have no Live2D equivalent and read as "working";
  // the e-key emotions map to the renderer's emotion names).

  var LIVE2D_STATE = {
    idle: 'idle', listening: 'listening', speaking: 'speaking',
    thinking: 'thinking', typing: 'typing', searching: 'searching',
    calculating: 'working', fixing: 'working', success: 'success',
    error: 'error', alert: 'thinking', sleeping: 'sleeping',
  };

  var LIVE2D_EMOTION = {
    e1: 'happy', e2: 'amused', e3: 'empathetic', e4: 'curious',
    e5: 'confused', e6: 'surprised', e7: 'embarrassed', e8: 'confident',
    e9: 'annoyed', e10: 'overwhelmed', e11: 'determined', e12: 'affectionate',
  };

  function createLive2d(onChange) {
    var wrapper = document.createElement('div');
    wrapper.className = 'waifu-sprites-live2d';
    // Drag handle above the iframe: pointer events inside the sandboxed
    // iframe cannot reach the overlay's drag logic, so the floating
    // overlay is moved by this bar (events here bubble to the overlay).
    var bar = document.createElement('div');
    bar.className = 'waifu-sprites-live2d-bar';
    bar.setAttribute('aria-hidden', 'true');
    bar.textContent = '\u280f';
    wrapper.appendChild(bar);

    var frame = null;
    var catalog = null;
    var catalogPromise = null;
    var channel = '';
    var modelId = 'hiyori';
    var zoom = 100;
    var mountedEl = null;
    var lastState = 'idle';
    var lastEmotion = '';

    function send(type, data) {
      if (frame && frame.contentWindow) {
        frame.contentWindow.postMessage(
          Object.assign({ source: 'waifu-host', channel: channel, type: type }, data || {}), '*');
      }
    }

    function selected() {
      return catalog && catalog.models.find(function (m) { return m.id === modelId; });
    }

    function receive(event) {
      var data = event.data;
      if (!frame || event.source !== frame.contentWindow || event.origin !== 'null' ||
          !data || data.source !== 'waifu-renderer' || data.channel !== channel) return;
      if (data.type === 'status' && typeof data.text === 'string') {
        onChange({ live2dStatus: data.text.slice(0, 200) });
      } else if (data.type === 'loading') {
        onChange({ live2dReady: false, live2dStatus: 'Loading ' + ((selected() || {}).name || '') + '…' });
      } else if (data.type === 'ready' && data.id === modelId) {
        var model = selected();
        var allowed = model ? model.expressions.map(function (e) { return e.name; }) : [];
        onChange({
          live2dReady: true, live2dStatus: 'Ready',
          expressions: (data.expressions || []).filter(function (n) { return allowed.indexOf(n) >= 0; }),
          motions: data.motions || [],
        });
      } else if (data.type === 'error') {
        onChange({ live2dReady: false, live2dStatus: String(data.text || 'Display unavailable').slice(0, 180) });
      } else if (data.type === 'zoom' && Number.isFinite(data.zoom)) {
        zoom = Math.max(5, Math.min(200, data.zoom));
        onChange({ live2dZoom: zoom });
      } else if (data.type === 'expression' && typeof data.expression === 'string') {
        onChange({ live2dExpression: data.expression });
      }
    }

    function resetFrame() {
      if (!catalog || !selected()) return;
      if (frame) frame.remove();
      channel = (crypto.randomUUID ? crypto.randomUUID()
        : 'ch-' + Date.now() + '-' + Math.floor(Math.random() * 1e9));
      frame = document.createElement('iframe');
      frame.className = 'waifu-sprites-live2d-frame';
      frame.title = 'Waifu Live2D display';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('credentialless', '');
      frame.src = new URL('renderer.html', ASSET_BASE).href;
      frame.addEventListener('load', function () {
        send('init', { scripts: catalog.scripts, model: selected() });
        send('zoom', { zoom: zoom });
        send('activity', { state: lastState, emotion: lastEmotion, force: true });
      });
      wrapper.appendChild(frame);
      onChange({ live2dReady: false, expressions: [], motions: [], live2dExpression: '' });
    }

    function loadCatalog() {
      if (catalogPromise) return catalogPromise;
      catalogPromise = fetch(new URL('assets.json', ASSET_BASE).href, { credentials: 'omit', cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('Live2D catalog unavailable');
          return r.json();
        })
        .then(function (cat) {
          if (!cat || cat.schema !== 1 || !Array.isArray(cat.models) ||
              !cat.models.length || !Array.isArray(cat.scripts)) {
            throw new Error('Invalid Live2D catalog');
          }
          catalog = cat;
          if (!cat.models.some(function (m) { return m.id === modelId; })) modelId = cat.defaultId;
          onChange({ live2dCatalog: cat, live2dStatus: 'Starting display…' });
          if (mountedEl) resetFrame();
          return cat;
        })
        .catch(function (err) { onChange({ live2dStatus: err.message }); });
      return catalogPromise;
    }
    loadCatalog();

    window.addEventListener('message', receive);

    return {
      mount: function (el) {
        mountedEl = el;
        if (wrapper.parentNode !== el) el.appendChild(wrapper);
        if (catalog && !frame) resetFrame();
        send('visible', { visible: true });
      },
      unmount: function () {
        send('visible', { visible: false });
        if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
        mountedEl = null;
      },
      pause: function () { send('visible', { visible: false }); },
      setModel: function (id) {
        if (catalog && !catalog.models.some(function (m) { return m.id === id; })) return;
        modelId = id;
        onChange({ live2dModel: id, live2dReady: false, live2dStatus: 'Loading ' + id + '…' });
        if (!catalog) { loadCatalog(); return; }
        if (frame) send('model', { model: selected() });
        else if (mountedEl) resetFrame();
      },
      setActivity: function (state, emotionKey) {
        lastState = LIVE2D_STATE[state] || 'idle';
        lastEmotion = emotionKey ? (LIVE2D_EMOTION[emotionKey] || '') : '';
        send('activity', { state: lastState, emotion: lastEmotion });
      },
      setZoom: function (value) {
        zoom = Math.max(5, Math.min(200, value));
        send('zoom', { zoom: zoom });
        onChange({ live2dZoom: zoom });
      },
      resetView: function () {
        zoom = 100;
        send('reset');
        onChange({ live2dZoom: zoom });
      },
      reload: function () { if (catalog) resetFrame(); },
      setExpression: function (name) { send('expression', { expression: name }); },
      setMotion: function (group, index) { send('motion', { group: group, index: index }); },
      destroy: function () {
        window.removeEventListener('message', receive);
        if (frame) frame.remove();
        if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
      },
    };
  }

  // ── Floating overlay ─────────────────────────────────────────────
  // Our own element appended to <body>; the app's markup is never read or
  // modified. Dragging moves only this node.

  function createOverlay(player, getSize) {
    var el = document.createElement('div');
    el.className = 'waifu-sprites-overlay';
    var stage = document.createElement('div');
    stage.className = 'waifu-sprites-overlay-stage';
    el.appendChild(stage);
    document.body.appendChild(el);

    var dragging = false;
    var offX = 0, offY = 0;

    el.addEventListener('pointerdown', function (e) {
      dragging = true;
      offX = e.clientX - el.offsetLeft;
      offY = e.clientY - el.offsetTop;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var w = el.offsetWidth, ht = el.offsetHeight;
      var x = Math.min(Math.max(0, e.clientX - offX), window.innerWidth - w);
      var y = Math.min(Math.max(0, e.clientY - offY), window.innerHeight - ht);
      el.style.left = x + 'px';
      el.style.top = y + 'px';
    });
    el.addEventListener('pointerup', function () { dragging = false; });
    el.addEventListener('pointercancel', function () { dragging = false; });

    function applySize() {
      var px = Math.max(120, Math.min(480, getSize() || 320));
      el.style.width = px + 'px';
    }

    return {
      stage: stage,
      applySize: applySize,
      destroy: function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
    };
  }

  // ── API helpers ──────────────────────────────────────────────────

  function apiGet(path) {
    if (SDK.fetchJSON) return SDK.fetchJSON(API + path);
    var headers = {};
    // Older dashboards expose the session token as a global instead of SDK.fetchJSON.
    if (window.__HERMES_SESSION_TOKEN__) {
      headers['X-Hermes-Session-Token'] = window.__HERMES_SESSION_TOKEN__;
    }
    return fetch(API + path, { credentials: 'same-origin', headers: headers }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function apiPost(path, body) {
    var headers = { 'Content-Type': 'application/json' };
    // Older dashboards expose the session token as a global instead of SDK.fetchJSON.
    if (window.__HERMES_SESSION_TOKEN__) {
      headers['X-Hermes-Session-Token'] = window.__HERMES_SESSION_TOKEN__;
    }
    var init = {
      method: 'POST',
      headers: headers,
      credentials: 'same-origin',
      body: JSON.stringify(body),
    };
    return fetch(API + path, init).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  // ── Dashboard tab component ──────────────────────────────────────

  function WaifuTab() {
    var state = React.useState({
      status: null, config: null, error: null,
      live2dCatalog: null, live2dModel: 'hiyori', live2dStatus: '',
      live2dReady: false, live2dZoom: 100, live2dExpression: '',
      expressions: [], motions: [],
    });
    var status = state[0].status;
    var config = state[0].config;
    var error = state[0].error;
    var setState = state[1];

    var searchState = React.useState('');
    var modelSearch = searchState[0];
    var setModelSearch = searchState[1];

    var stageRef = React.useRef(null);
    var playerRef = React.useRef(null);
    var live2dRef = React.useRef(null);
    var overlayRef = React.useRef(null);
    var cfgRef = React.useRef(null);
    var rendererRef = React.useRef('sprites');
    var containerRef = React.useRef(null);
    var statusRef = React.useRef(null);
    cfgRef.current = config;

    // The active display engine (video player or Live2D iframe) owns the
    // tab stage / overlay stage; the inactive one is detached and paused.
    function mountActive(el) {
      containerRef.current = el || null;
      var active = rendererRef.current === 'live2d' ? live2dRef.current : playerRef.current;
      var other = rendererRef.current === 'live2d' ? playerRef.current : live2dRef.current;
      if (other && other.unmount) other.unmount();
      if (active && el) active.mount(el);
    }

    function pauseDisplays() {
      if (playerRef.current) playerRef.current.pause();
      if (live2dRef.current) live2dRef.current.pause();
    }

    // Drive whichever renderer is active from a backend status payload.
    function driveDisplay(s) {
      statusRef.current = s || null;
      if (!s) return;
      if (rendererRef.current === 'live2d' && live2dRef.current) {
        live2dRef.current.setActivity(s.state || 'idle', s.emotion || '');
        return;
      }
      var player = playerRef.current;
      if (!player) return;
      if (s.emotion) {
        if (!player.setEmotion(s.emotion)) player.setState(s.state || 'idle');
      } else if (s.state) {
        player.setState(s.state);
      }
    }

    // One-time engine setup: players, overlay, clip source, first clip.
    React.useEffect(function () {
      var player = createPlayer(function () {});
      playerRef.current = player;
      var live2d = createLive2d(function (patch) {
        setState(function (s) { return Object.assign({}, s, patch); });
      });
      live2dRef.current = live2d;

      var overlay = null;
      apiGet('/config').then(function (cfg) {
        setState(function (s) { return Object.assign({}, s, { config: cfg }); });
        rendererRef.current = (cfg && cfg.renderer === 'live2d') ? 'live2d' : 'sprites';
        if (cfg && cfg.live2d_model) live2d.setModel(cfg.live2d_model);
        applyOverlay(cfg);
        resolveSource(cfg);
      }).catch(function () {
        applyOverlay(null);
        resolveSource(null);
      });

      function applyOverlay(cfg) {
        var enabled = !cfg || cfg.overlay_enabled !== false;
        if (enabled && !overlay) {
          overlay = createOverlay(player, function () {
            return cfgRef.current && cfgRef.current.overlay_size;
          });
          overlayRef.current = overlay;
          overlay.applySize();
          mountActive(overlay.stage);
        } else if (!enabled && overlay) {
          pauseDisplays();
          overlay.destroy();
          overlay = null;
          overlayRef.current = null;
        }
      }

      function resolveSource(cfg) {
        if (rendererRef.current === 'live2d') {
          if (!containerRef.current) mountActive(stageRef.current);
          live2d.setActivity('idle', '');
          return;
        }
        var mode = (cfg && cfg.video_source) || 'auto';
        if (mode === 'cdn') {
          player.setSource('cdn');
          player.setState('idle');
          return;
        }
        apiGet('/videos').then(function (res) {
          var hasLocal = res && res.videos && res.videos.length > 0;
          var src = mode === 'local' || (mode === 'auto' && hasLocal) ? 'local' : 'cdn';
          player.setSource(src);
          player.setState('idle');
        }).catch(function () {
          player.setSource('cdn');
          player.setState('idle');
        });
      }

      return function cleanup() {
        player.destroy();
        live2d.destroy();
        if (overlay) overlay.destroy();
        playerRef.current = null;
        live2dRef.current = null;
        overlayRef.current = null;
      };
    }, []);

    // Poll the backend for agent state; drive the player from it.
    React.useEffect(function () {
      var stopped = false;
      var timer = null;
      var applied = null;

      function tick() {
        apiGet('/status').then(function (s) {
          if (stopped) return;
          setState(function (prev) { return Object.assign({}, prev, { status: s, error: null }); });
          var player = playerRef.current;
          // The same state persists across polls; only re-drive the player
          // when the reported state/emotion actually changes.
          var sig = (s.emotion || '') + '>' + (s.state || '');
          if (!player && rendererRef.current !== 'live2d') {
            // Neither engine ready yet; keep the signature unapplied.
          } else if (sig !== applied) {
            applied = sig;
            driveDisplay(s);
          }
          schedule();
        }).catch(function (err) {
          if (stopped) return;
          setState(function (prev) {
            return Object.assign({}, prev, { error: 'backend unreachable — ' + err.message });
          });
          schedule();
        });
      }

      function schedule() {
        if (stopped) return;
        var ms = 2000;
        if (cfgRef.current && cfgRef.current.poll_interval_ms) {
          ms = Math.max(500, cfgRef.current.poll_interval_ms);
        }
        timer = setTimeout(tick, ms);
      }

      tick();
      return function cleanup() {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    }, []);

    function saveConfig(patch) {
      return apiPost('/config', patch).then(function (res) {
        var cfg = (res && res.config) || null;
        setState(function (s) { return Object.assign({}, s, { config: cfg }); });
        if (playerRef.current && overlayRef.current) overlayRef.current.applySize();
        return cfg;
      }).catch(function (err) {
        setState(function (s) { return Object.assign({}, s, { error: 'config save failed — ' + err.message }); });
        return null;
      });
    }

    function toggleOverlay() {
      var enabled = !(cfgRef.current && cfgRef.current.overlay_enabled !== false);
      saveConfig({ overlay_enabled: enabled }).then(function (cfg) {
        if (!cfg) return;
        if (cfg.overlay_enabled === false) {
          if (overlayRef.current) {
            pauseDisplays();
            overlayRef.current.destroy();
            overlayRef.current = null;
          }
          mountActive(stageRef.current);
        } else {
          var overlay = createOverlay(playerRef.current, function () { return cfg.overlay_size; });
          overlayRef.current = overlay;
          overlay.applySize();
          mountActive(overlay.stage);
        }
      });
    }

    function setRenderer(mode) {
      rendererRef.current = mode;
      saveConfig({ renderer: mode }).then(function () {
        var target = containerRef.current ||
          (overlayRef.current && overlayRef.current.stage) || stageRef.current;
        mountActive(target);
        if (statusRef.current) driveDisplay(statusRef.current);
        else if (mode === 'live2d' && live2dRef.current) live2dRef.current.setActivity('idle', '');
        else if (playerRef.current) playerRef.current.setState('idle');
      });
    }

    function pickModel(id) {
      if (live2dRef.current) live2dRef.current.setModel(id);
      saveConfig({ live2d_model: id });
    }

    function setManual(body) {
      apiPost('/state', body).catch(function (err) {
        setState(function (s) {
          return Object.assign({}, s, { error: 'state change failed — ' + err.message });
        });
      });
    }

    var display = status ? (status.emotion ? status.emotion : status.state) : null;
    var labelText = status
      ? (status.emotion ? emotionLabel(EMOTION_BY_KEY[status.emotion] || status.emotion)
                        : stateLabel(status.state || 'idle'))
      : 'Waiting for agent…';

    var stateButtons = Object.keys(STATE_NUM).map(function (name) {
      return h('button', {
        key: name,
        className: 'waifu-sprites-chip' + (display === name ? ' waifu-sprites-active' : ''),
        onClick: function () { setManual({ state: name }); },
      }, stateLabel(name));
    });

    var emotionButtons = Object.keys(EMOTION_NUM).map(function (key) {
      var eKey = 'e' + EMOTION_NUM[key];
      return h('button', {
        key: key,
        className: 'waifu-sprites-chip' + (display === eKey ? ' waifu-sprites-active' : ''),
        onClick: function () { setManual({ emotion: eKey }); },
      }, emotionLabel(key));
    });

    var overlayOn = config ? config.overlay_enabled !== false : true;
    var renderer = (config && config.renderer === 'live2d') ? 'live2d' : 'sprites';
    var live2dModels = state[0].live2dCatalog ? state[0].live2dCatalog.models : [];
    var currentModel = state[0].live2dModel || (config && config.live2d_model) || 'hiyori';
    var visibleModels = live2dModels.filter(function (m) {
      return !modelSearch || m.name.toLowerCase().indexOf(modelSearch.toLowerCase()) >= 0;
    });

    var live2dSection = renderer === 'live2d' ? h('div', { className: 'waifu-sprites-section' },
      h('div', { className: 'waifu-sprites-section-title' }, 'Live2D model'),
      h('div', { className: 'waifu-sprites-note waifu-sprites-live2d-status' },
        state[0].live2dStatus || 'Loading model catalog…'),
      h('div', { className: 'waifu-sprites-settings' },
        h('label', { className: 'waifu-sprites-setting' },
          'Search ',
          h('input', {
            type: 'search', value: modelSearch, placeholder: 'Search models',
            onChange: function (e) { setModelSearch(e.target.value); },
          })
        ),
        h('label', { className: 'waifu-sprites-setting' },
          'Zoom ',
          h('input', {
            type: 'range', min: 5, max: 200, step: 5, value: state[0].live2dZoom,
            onChange: function (e) {
              if (live2dRef.current) live2dRef.current.setZoom(parseInt(e.target.value, 10));
            },
          }),
          h('span', { className: 'waifu-sprites-value' }, state[0].live2dZoom, '%')
        ),
        h('label', { className: 'waifu-sprites-setting' },
          'Expression ',
          h('select', {
            value: state[0].live2dExpression,
            disabled: !state[0].live2dReady || !state[0].expressions.length,
            onChange: function (e) {
              if (live2dRef.current) live2dRef.current.setExpression(e.target.value);
            },
          },
            h('option', { value: '' }, state[0].expressions.length ? 'Default expression' : 'No expression files'),
            state[0].expressions.map(function (name) {
              return h('option', { key: name, value: name }, name);
            })
          )
        ),
        h('label', { className: 'waifu-sprites-setting' },
          'Motion ',
          h('select', {
            value: '',
            disabled: !state[0].live2dReady || !state[0].motions.length,
            onChange: function (e) {
              var item = state[0].motions[parseInt(e.target.value, 10)];
              if (item && live2dRef.current) live2dRef.current.setMotion(item.group, item.index);
              e.target.value = '';
            },
          },
            h('option', { value: '' }, state[0].motions.length ? 'Play a motion…' : 'No motions'),
            state[0].motions.map(function (motion, i) {
              return h('option', { key: i, value: String(i) },
                (motion.group || 'Default group') + ' · ' + (motion.index + 1));
            })
          )
        ),
        h('button', {
          className: 'waifu-sprites-chip',
          onClick: function () { if (live2dRef.current) live2dRef.current.reload(); },
        }, 'Reload display'),
        h('button', {
          className: 'waifu-sprites-chip',
          onClick: function () { if (live2dRef.current) live2dRef.current.resetView(); },
        }, 'Reset view')
      ),
      h('div', { className: 'waifu-sprites-models' },
        visibleModels.map(function (m) {
          return h('button', {
            key: m.id,
            className: 'waifu-sprites-model-card' + (m.id === currentModel ? ' waifu-sprites-active' : ''),
            title: m.name,
            onClick: function () { pickModel(m.id); },
          },
            h('img', {
              src: m.image, alt: '', loading: 'lazy',
              referrerPolicy: 'no-referrer', crossOrigin: 'anonymous',
              onError: function (e) { e.currentTarget.hidden = true; },
            }),
            h('span', null, m.name)
          );
        }),
        visibleModels.length ? null : h('div', { className: 'waifu-sprites-note' },
          live2dModels.length ? 'No models match your search.' : 'Loading model catalog…')
      ),
      h('div', { className: 'waifu-sprites-note' },
        live2dModels.length + ' pinned CDN models · scroll on the character to zoom · drag it to move')
    ) : null;

    return h('div', { className: 'waifu-sprites-tab' },
      h('div', { className: 'waifu-sprites-header' },
        h('h2', { className: 'waifu-sprites-title' }, 'Waifu Sprites'),
        h('span', { className: 'waifu-sprites-pill' }, labelText)
      ),
      error ? h('div', { className: 'waifu-sprites-error' }, error) : null,
      h('div', { className: 'waifu-sprites-panel' },
        h('div', {
          ref: stageRef,
          className: 'waifu-sprites-stage' + (overlayOn ? ' waifu-sprites-stage-overlay' : ''),
        })
      ),
      overlayOn ? h('div', { className: 'waifu-sprites-note' },
        renderer === 'live2d'
          ? 'The companion floats above the dashboard — drag it by the bar above the character. Uncheck the overlay to dock it here.'
          : 'The sprite floats above the dashboard — drag it anywhere. Uncheck the overlay to dock it here.') : null,
      h('div', { className: 'waifu-sprites-section' },
        h('div', { className: 'waifu-sprites-section-title' }, 'States'),
        h('div', { className: 'waifu-sprites-chips' }, stateButtons)
      ),
      h('div', { className: 'waifu-sprites-section' },
        h('div', { className: 'waifu-sprites-section-title' }, 'Emotions'),
        h('div', { className: 'waifu-sprites-chips' }, emotionButtons)
      ),
      h('div', { className: 'waifu-sprites-section' },
        h('div', { className: 'waifu-sprites-section-title' }, 'Settings'),
        h('div', { className: 'waifu-sprites-settings' },
          h('label', { className: 'waifu-sprites-setting' },
            h('input', {
              type: 'checkbox',
              checked: overlayOn,
              onChange: toggleOverlay,
            }),
            ' Floating overlay'
          ),
          h('label', { className: 'waifu-sprites-setting' },
            'Size ',
            h('input', {
              type: 'range',
              min: 120,
              max: 480,
              step: 20,
              value: (config && config.overlay_size) || 320,
              onChange: function (e) { saveConfig({ overlay_size: parseInt(e.target.value, 10) }); },
            }),
            h('span', { className: 'waifu-sprites-value' }, (config && config.overlay_size) || 320, 'px')
          ),
          h('label', { className: 'waifu-sprites-setting' },
            'Refresh ',
            h('select', {
              value: String((config && config.poll_interval_ms) || 2000),
              onChange: function (e) { saveConfig({ poll_interval_ms: parseInt(e.target.value, 10) }); },
            },
              h('option', { value: '1000' }, '1s'),
              h('option', { value: '2000' }, '2s'),
              h('option', { value: '5000' }, '5s')
            )
          ),
          h('label', { className: 'waifu-sprites-setting' },
            'Renderer ',
            h('select', {
              value: renderer,
              onChange: function (e) { setRenderer(e.target.value); },
            },
              h('option', { value: 'sprites' }, 'Sprites (video)'),
              h('option', { value: 'live2d' }, 'Live2D')
            )
          ),
          renderer === 'sprites' ? h('label', { className: 'waifu-sprites-setting' },
            'Clips ',
            h('select', {
              value: (config && config.video_source) || 'auto',
              onChange: function (e) {
                var mode = e.target.value;
                saveConfig({ video_source: mode }).then(function (cfg) {
                  if (!playerRef.current) return;
                  if (mode === 'cdn') playerRef.current.setSource('cdn');
                  else if (mode === 'local') playerRef.current.setSource('local');
                  else {
                    apiGet('/videos').then(function (res) {
                      playerRef.current.setSource(res && res.videos && res.videos.length ? 'local' : 'cdn');
                    }).catch(function () { playerRef.current.setSource('cdn'); });
                  }
                });
              },
            },
              h('option', { value: 'auto' }, 'Auto (local if present)'),
              h('option', { value: 'cdn' }, 'CDN (pinned)'),
              h('option', { value: 'local' }, 'Local videos/ only')
            )
          ) : null
        )
      ),
      live2dSection
    );
  }

  PLUGINS.register('waifu-sprites', WaifuTab);
})();
