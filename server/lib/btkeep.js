/*
 * Keep connected: connects one paired Bluetooth audio device again whenever
 * the TV is on and it is not (config.keepBluetooth, its address; off when empty).
 *
 * Disconnecting it by hand pauses this until it is connected by hand again or
 * the TV is next switched on, so the device can be used elsewhere.
 *
 * Headphones that connect on their own bring up LG's question whether to move
 * the sound, which holds the sound back until answered. It is answered with
 * yes, once for each connection, and only where the sound would otherwise go
 * to the speakers or the headphone jack.
 *
 * While it is connected, btidle.js pauses the stream when the TV is silent.
 * Strict ES5 for Node 0.12.2 on webOS 4.
 */
var CHECK_MS = 30000;
var ADDRESS = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

/** @type {function(string, Object, function(any): void): void} */
var luna = null;
var config = null;
var liveState = null;
var btAudio = null;
var btIdle = null;
var paused = false;
var wasConnected = null;
var checking = false;
var timer = null;

function init(opts) {
  luna = opts.luna;
  config = opts.config;
  liveState = opts.liveState;
  btAudio = opts.btAudio;
  btIdle = opts.btIdle || null;
}

function address() {
  var a = config && config.keepBluetooth;
  return typeof a === 'string' && ADDRESS.test(a) ? a.toLowerCase() : '';
}

function takeSound(cb) {
  luna('com.webos.service.settings/getSystemSettings', { category: 'sound', keys: ['soundOutput'] }, function (r) {
    var out = (r && r.settings && r.settings.soundOutput) || '';
    if (!/^(tv_speaker|internal|headphone)$/.test(out)) return cb();
    luna('com.webos.service.settings/setSystemSettings', { category: 'sound', settings: { soundOutput: 'bt_soundbar' } }, function () {
      luna('com.webos.service.btaudiosrc/notifyUserSelection',
        { address: address(), type: 'incomingBluetooth', button: 'accept' }, function () { cb(); });
    });
  });
}

function check() {
  var wanted = address();
  var power = liveState.state.snapshot().power || {};
  if (!wanted || checking || power.systemOn !== true) return;
  checking = true;
  function done() { checking = false; }
  btAudio.list(function (r) {
    var device = ((r && r.devices) || []).filter(function (d) { return d.address === wanted; })[0];
    if (!device) return done();
    if (device.state === 'connected') {
      var isNew = wasConnected === false;
      wasConnected = true;
      if (!isNew) return done();
      paused = false;
      return takeSound(done);
    }
    wasConnected = false;
    if (paused || device.state !== 'disconnected') return done();
    btAudio.act('connect', wanted, function (status, body) {
      if (body && body.ok) console.log('btkeep: connecting ' + (device.name || wanted));
      done();
      // Read again once it has settled, for its sound.
      if (body && body.ok) setTimeout(check, 8000);
    });
  });
}

// A connect or disconnect asked for by hand.
function asked(action, target) {
  if (String(target).toLowerCase() !== address()) return;
  if (action === 'disconnect') paused = true;
  if (action === 'connect') paused = false;
}

function start() {
  if (timer) return;
  if (btIdle) btIdle.follow(address());
  timer = setInterval(check, CHECK_MS);
  liveState.state.onChange(function (ev) {
    if (ev.group !== 'power' || ev.key !== 'systemOn' || ev.value !== true) return;
    paused = false;
    setTimeout(check, 5000);
  });
  setTimeout(check, 5000);
}

// config.keepBluetooth has just been changed.
function changed() {
  paused = false;
  wasConnected = null;
  if (btIdle) btIdle.follow(address());
  check();
}

module.exports = { init: init, start: start, check: check, changed: changed, asked: asked, address: address, ADDRESS: ADDRESS };
