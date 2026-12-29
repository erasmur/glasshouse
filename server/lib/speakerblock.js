/*
 * Keeps the sound off the TV's own speakers, for an owner who only listens on
 * headphones. Off until switched on (config.blockSpeakers).
 *
 * The TV has no setting to leave the speakers out, and a mute is one press of
 * the remote away. So an output that uses them is changed as soon as the audio
 * service reports it: to Bluetooth where a device is connected, or else to the
 * headphone jack, which the TV accepts with nothing plugged in (a C3, webOS 9)
 * and which leaves the speakers silent.
 * Strict ES5 for Node 0.12.2 on webOS 4.
 */
var RETRY_MS = 2000;
var RETRIES = 5;
// Bluetooth that falls back to the speakers within this is not tried again at once.
var BT_AGAIN_MS = 3000;

/** @type {function(string, Object, function(any): void): void} */
var luna = null;
var config = null;
var liveState = null;
var btAudio = null;
var retryMs = RETRY_MS;
var watching = false;
var moving = false;
var current = '';
var retryTimer = null;
var btTriedAt = 0;

function init(opts) {
  luna = opts.luna;
  config = opts.config;
  liveState = opts.liveState;
  btAudio = opts.btAudio;
  retryMs = typeof opts.retryMs === 'number' ? opts.retryMs : RETRY_MS;
}

function enabled() {
  return !!(config && config.blockSpeakers === true);
}

// tv_external_speaker is the speakers with optical, and internal is their name on some firmware.
function usesSpeakers(id) {
  return /^(tv_|internal|builtin_)/.test(String(id || ''));
}

// The outputs left to choose from.
function allowed(ids) {
  return enabled() ? ids.filter(function (id) { return !usesSpeakers(id); }) : ids;
}

function setOutput(id, cb) {
  luna('com.webos.service.settings/setSystemSettings',
    { category: 'sound', settings: { soundOutput: id } }, function (r) { cb(!!(r && r.returnValue)); });
}

function quietOutput(cb) {
  btAudio.list(function (r) {
    var connected = ((r && r.devices) || []).some(function (d) { return d.state === 'connected'; });
    if (!connected || Date.now() - btTriedAt < BT_AGAIN_MS) return cb('headphone');
    btTriedAt = Date.now();
    cb('bt_soundbar');
  });
}

function moveOff(triesLeft) {
  if (moving || !enabled() || !usesSpeakers(current)) return;
  clearTimeout(retryTimer);
  if (!triesLeft) return console.error('speakerblock: the sound is still on ' + current);
  moving = true;
  var from = current;
  quietOutput(function (id) {
    if (!enabled()) { moving = false; return; }
    setOutput(id, function (ok) {
      moving = false;
      if (ok) console.log('speakerblock: ' + from + ' changed to ' + id);
      // The audio service's next reply names the new output and ends this.
      retryTimer = setTimeout(function () { moveOff(triesLeft - 1); }, retryMs);
    });
  });
}

function audioReply(response) {
  var vs = response && response.volumeStatus;
  var id = vs && vs.soundOutput ? vs.soundOutput : response && response.scenario;
  if (!id) return;
  current = String(id).replace(/^mastervolume_/, '');
  if (usesSpeakers(current)) moveOff(RETRIES);
  else clearTimeout(retryTimer);
}

function watch(on) {
  if (on === watching) return;
  watching = on;
  liveState.groups.audio.onReply = on ? audioReply : null;
  liveState[on ? 'startGroup' : 'stopGroup']('audio');
}

function readOutput(cb) {
  luna('com.webos.service.settings/getSystemSettings', { category: 'sound', keys: ['soundOutput'] }, function (r) {
    cb((r && r.settings && r.settings.soundOutput) || '');
  });
}

function start() {
  if (enabled()) watch(true);
}

/*
 * config.blockSpeakers has just been changed: applies it. Switched off, sound
 * left on the headphone jack goes back to the speakers.
 */
function changed(cb) {
  clearTimeout(retryTimer);
  watch(enabled());
  readOutput(function (id) {
    current = id;
    if (enabled()) {
      // Already watched for MQTT, the group has no first reply to act on.
      moveOff(RETRIES);
      return cb({ ok: true });
    }
    if (id !== 'headphone') return cb({ ok: true });
    setOutput('tv_speaker', function (ok) { cb({ ok: ok }); });
  });
}

module.exports = { init: init, start: start, changed: changed, enabled: enabled, usesSpeakers: usesSpeakers, allowed: allowed };
