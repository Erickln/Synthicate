// DemocraJam Phase 0 playback spike. Throwaway; not part of the app.
/* global YT */
'use strict';

// Well-known music videos believed to be embeddable. Replace them with YouTube Music IDs.
const DEFAULT_PLAYLIST = ['dQw4w9WgXcQ', '9bZkp7q19f0', 'JGwWNGJdvx8'];

const STATE_NAMES = {
  '-1': 'UNSTARTED',
  0: 'ENDED',
  1: 'PLAYING',
  2: 'PAUSED',
  3: 'BUFFERING',
  5: 'CUED',
};

const ERROR_NAMES = {
  2: 'INVALID_PARAM (bad videoId)',
  5: 'HTML5_ERROR (cannot play in HTML5 player)',
  100: 'NOT_FOUND (removed or private)',
  101: 'EMBED_DISALLOWED (owner blocks embedding)',
  150: 'EMBED_DISALLOWED (same as 101)',
  153: 'MISSING_REFERRER (origin / referrer not sent)',
};

const $ = (id) => document.getElementById(id);
const logEl = $('log');
const statusEl = $('status');
const playlistEl = $('playlist');

let player = null;
let cursor = 0;
let gestureSeen = false; // clicks/keys on THIS page (clicks inside the cross-origin iframe are invisible)
let iframeInteraction = false; // focus moved into the player iframe (user clicked the video)
let appPauseRequested = false; // set when our own controls call pauseVideo()
const autoplayTrack = { firstPlayingAt: null, pausedAt: null };
const autoMode = new URLSearchParams(location.search).get('auto'); // null | '1' | 'muted'

function ts() {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function log(msg) {
  const line = `[${ts()}] [${document.visibilityState}] ${msg}`;
  logEl.textContent = line + '\n' + logEl.textContent;
  console.log(line);
}

function playlist() {
  return playlistEl.value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

function currentTitle() {
  try {
    const d = player.getVideoData();
    return d && d.title ? `"${d.title}" (${d.video_id})` : '(no title yet)';
  } catch {
    return '(n/a)';
  }
}

function updateStatus(extra) {
  const ids = playlist();
  statusEl.textContent =
    `track ${cursor + 1}/${ids.length} id=${ids[cursor] || '-'} | ` +
    `muted=${player && player.isMuted ? player.isMuted() : '?'} | ` +
    `gesture=${gestureSeen}` + (extra ? ` | ${extra}` : '');
}

function loadAt(index, reason) {
  const ids = playlist();
  if (ids.length === 0) {
    log('playlist empty');
    return;
  }
  cursor = ((index % ids.length) + ids.length) % ids.length;
  log(`loadVideoById(${ids[cursor]}) reason=${reason}`);
  player.loadVideoById(ids[cursor]);
  updateStatus();
}

function next(reason) {
  loadAt(cursor + 1, reason);
}

// Called by the IFrame API script once it has loaded.
window.onYouTubeIframeAPIReady = function onYouTubeIframeAPIReady() {
  log(`IFrame API ready. origin=${location.origin} autoMode=${autoMode}`);
  if (location.protocol === 'file:') {
    log('WARNING: opened via file://. Serve over http (see README) or the API will misbehave.');
  }
  player = new YT.Player('player', {
    host: 'https://www.youtube.com', // not youtube-nocookie: we need the Premium session cookies
    videoId: playlist()[0],
    playerVars: {
      autoplay: 0,
      playsinline: 1,
      rel: 0,
      origin: location.origin,
    },
    events: {
      onReady,
      onStateChange,
      onError,
      onAutoplayBlocked: () => log('onAutoplayBlocked fired: the browser blocked autoplay'),
    },
  });
};

function onReady() {
  log(`player ready. ${currentTitle()}`);
  updateStatus();
  if (autoMode) {
    if (autoMode === 'muted') player.mute();
    else player.unMute();
    log(`AUTOPLAY TEST: calling playVideo() with no user gesture (muted=${autoMode === 'muted'})`);
    player.playVideo();
    setTimeout(reportAutoplay, 5000);
  }
}

// Verdict is based on whether PLAYING was ever reached, not on the state at the 5 s mark.
function reportAutoplay() {
  const st = STATE_NAMES[player.getPlayerState()];
  const { firstPlayingAt, pausedAt } = autoplayTrack;
  let verdict;
  if (firstPlayingAt === null) {
    verdict = 'BLOCKED: never reached PLAYING';
  } else if (pausedAt === null) {
    verdict = 'WORKED: started without a gesture and is still playing';
  } else {
    verdict =
      `STARTED without a gesture, then PAUSED at t=${pausedAt}s ` +
      (iframeInteraction ? '(you interacted with the player iframe: user pause, not a block)' : '(no interaction detected: likely browser/player policy)');
  }
  log(`AUTOPLAY RESULT after 5 s: ${verdict} | now=${st} pageGesture=${gestureSeen} iframeInteraction=${iframeInteraction}`);
}

function onStateChange(e) {
  log(`state=${STATE_NAMES[e.data] ?? e.data} t=${safeTime()} ${currentTitle()}`);
  updateStatus(STATE_NAMES[e.data]);
  if (e.data === YT.PlayerState.PLAYING && autoplayTrack.firstPlayingAt === null && !gestureSeen) {
    autoplayTrack.firstPlayingAt = safeTime();
  }
  if (e.data === YT.PlayerState.PAUSED) {
    if (autoplayTrack.firstPlayingAt !== null && autoplayTrack.pausedAt === null && !gestureSeen) {
      autoplayTrack.pausedAt = player.getCurrentTime().toFixed(1);
    }
    if (appPauseRequested) {
      appPauseRequested = false;
    } else {
      log(
        'PAUSED was NOT requested by page controls -> ' +
          (iframeInteraction ? 'most likely a click/key inside the player iframe' : 'player/browser initiated (or a media key)'),
      );
    }
  }
  if (e.data === YT.PlayerState.ENDED) {
    log('ENDED -> advancing (simulates host_pop_next)');
    next('ended');
  }
}

function onError(e) {
  const code = e.data;
  log(`onError data=${code} (${ERROR_NAMES[code] || 'UNKNOWN'}) id=${playlist()[cursor]} -> auto-skip in 1 s`);
  setTimeout(() => next(`error ${code}`), 1000);
}

function safeTime() {
  try {
    return player.getCurrentTime().toFixed(1) + '/' + player.getDuration().toFixed(0);
  } catch {
    return '?';
  }
}

// Heartbeat: shows whether timers are throttled in background tabs.
let lastBeat = Date.now();
setInterval(() => {
  if (!player || !player.getPlayerState) return;
  const now = Date.now();
  const gap = ((now - lastBeat) / 1000).toFixed(1);
  lastBeat = now;
  log(`heartbeat gap=${gap}s state=${STATE_NAMES[player.getPlayerState()]} t=${safeTime()}`);
}, 5000);

document.addEventListener('visibilitychange', () => log(`visibilitychange -> ${document.visibilityState}`));
// Clicking the video moves focus into the iframe: the parent window blurs with the iframe as activeElement.
window.addEventListener('blur', () => {
  setTimeout(() => {
    if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
      iframeInteraction = true;
      log('focus moved INTO the player iframe (you clicked/tapped the video)');
    }
  }, 0);
});
window.addEventListener('focus', () => log('page focus returned'));
document.addEventListener('pointerdown', () => { gestureSeen = true; }, { capture: true, once: true });
document.addEventListener('keydown', () => { gestureSeen = true; }, { capture: true, once: true });

// Controls
playlistEl.value = DEFAULT_PLAYLIST.join('\n');

$('start').addEventListener('click', () => {
  log('Start party clicked: playVideo() inside a user gesture');
  player.unMute();
  player.playVideo();
});
$('pause').addEventListener('click', () => {
  log('Pause clicked');
  appPauseRequested = true;
  player.pauseVideo();
});
$('resume').addEventListener('click', () => {
  log('Resume clicked');
  player.playVideo();
});
$('next').addEventListener('click', () => next('manual next'));
$('jump').addEventListener('click', () => {
  log('Jump to end clicked');
  const d = player.getDuration();
  if (d > 12) {
    log(`seekTo(${(d - 10).toFixed(0)})`);
    player.seekTo(d - 10, true);
  }
});
$('mute').addEventListener('click', () => {
  log(`Toggle mute clicked (was muted=${player.isMuted()})`);
  if (player.isMuted()) player.unMute();
  else player.mute();
  setTimeout(updateStatus, 100);
});
$('loadSingle').addEventListener('click', () => {
  const id = $('single').value.trim();
  if (!id) return;
  log(`loadVideoById(${id}) reason=manual single`);
  player.loadVideoById(id);
});
$('loadInvalid').addEventListener('click', () => {
  log('loadVideoById(xxxxxxxxxxx) reason=invalid-id test');
  player.loadVideoById('xxxxxxxxxxx');
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(logEl.textContent);
    log('log copied to clipboard');
  } catch (err) {
    log(`copy failed (${err}); select the log text manually`);
  }
});
$('clear').addEventListener('click', () => { logEl.textContent = ''; });
