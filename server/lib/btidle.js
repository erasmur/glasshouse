/*
 * Pauses the Bluetooth stream to the kept device (btkeep.js) while the TV is
 * silent, muted or at volume 0. LG's btaudiosrc streams for as long as the
 * sound goes to Bluetooth, silence included, and headphones connected to two
 * devices play only the one that streams: the other, a computer, stayed silent.
 *
 * The device stays connected. The start takes about half a second, so that much
 * of the first sound after a pause is lost.
 *
 * btaudiosrc answers a start with a stop and a start of its own. A second start
 * sent in between left the Bluetooth service streaming whatever it was told, so
 * nothing is sent until the state has settled. LG's own starts, one for each app
 * opened, can end up there too: stops without effect end in a disconnect, and
 * btkeep.js connects the device again.
 *
 * Silence is read from the TV's mix with arecord, on a capture device of its
 * own: LG's stream takes the first one (hw:0,10) each time it starts. Without a
 * capture the stream is left running.
 * Strict ES5 for Node 0.12.2 on webOS 4.
 */
var fs = require('fs');
var child_process = require('child_process');
var children = require('./children');
var lunaModule = require('./luna');

var BLUETOOTH = 'com.webos.service.bluetooth2/a2dp/';
var QUIET_MS = 5000;
var SETTLE_MS = 2000;
// For a start the state has not answered yet, which took up to 0.9 s.
var START_MS = 5000;
var RETRY_MS = 10000;
var STOP_TRIES = 3;
var RECONNECT_AGAIN_MS = 120000;
// Peak of a 16-bit sample. The mix is exactly 0 with nothing playing (a C3, webOS 9).
var QUIET_PEAK = 4;
// Bytes from one sample looked at to the next: every eighth, left channel.
var STEP = 32;

var opts = {
  now: function () { return Date.now(); },
  launch: children.launch,
  spawn: child_process.spawn,
  subscribe: function (uri, payload, handlers) { return new lunaModule.Subscription(uri, payload, null, handlers); },
  readPcmList: function () { return fs.readFileSync('/proc/asound/pcm', 'utf8'); }
};
/** @type {function(string, Object, function(any): void): void} */
var luna = null;

var address = '';
var statusSub = null;
var volumeSub = null;
var retryTimer = null;
var ticker = null;
var capture = null;
var captureFailedAt = 0;
var connected = false;
var playing = false;
var muted = false;
var output = '';
var playingSince = 0;
var soundAt = 0;
var sentAt = 0;
var changedAt = 0;
var sending = false;
var stops = 0;
var reconnectedAt = 0;

function init(o) {
  luna = o.luna;
  for (var k in opts) {
    if (Object.prototype.hasOwnProperty.call(o, k)) opts[k] = o[k];
  }
}

function findDevice() {
  var text;
  try { text = opts.readPcmList(); } catch (e) { return ''; }
  var m = /^(\d+)-12: (?:lg115x\.12 |.*capture App).*capture \d/m.exec(text);
  return m ? 'hw:' + parseInt(m[1], 10) + ',12' : '';
}

function audible(now) {
  if (muted) return false;
  if (!capture) return true;
  if (!capture.heard) return playing;
  return now - Math.max(soundAt, playingSince) < QUIET_MS;
}

function update() {
  var now = opts.now();
  if (!connected || sending || output !== 'bt_soundbar') return;
  if (now - changedAt < SETTLE_MS || (sentAt > changedAt && now - sentAt < (playing ? SETTLE_MS : START_MS))) return;
  var wanted = audible(now);
  if (wanted === playing) return;
  sentAt = now;
  if (wanted) stops = 0;
  else if (++stops > STOP_TRIES) {
    if (reconnectedAt && now - reconnectedAt < RECONNECT_AGAIN_MS) return;
    reconnectedAt = now;
    console.log('btidle: the stream does not stop; reconnecting');
    luna('com.webos.service.btaudiosrc/disconnect', { address: address }, function () { });
    return;
  }
  sending = true;
  var method = wanted ? 'startStreaming' : 'stopStreaming';
  luna(BLUETOOTH + 'internal/' + method, { address: address }, function (r) {
    sending = false;
    if (!r || r.returnValue !== true) console.error('btidle: ' + method + ' failed: ' + ((r && r.errorText) || 'no answer'));
  });
}

function peakOver(chunk, floor) {
  for (var i = 0; i + 1 < chunk.length; i += STEP) {
    if (Math.abs(chunk.readInt16LE(i)) > floor) return true;
  }
  return false;
}

function startCapture() {
  if (capture || (captureFailedAt && opts.now() - captureFailedAt < RETRY_MS)) return;
  var device = findDevice();
  if (!device) return;
  var mine = capture = { child: null, heard: false };
  opts.launch(function () {
    if (capture !== mine) return;
    var errText = '';
    function failed() {
      if (capture !== mine) return;
      capture = null;
      if (!captureFailedAt) console.error('btidle: capture stopped' + (errText ? ': ' + errText.trim() : ''));
      captureFailedAt = opts.now();
      update();
    }
    try {
      mine.child = opts.spawn('arecord', ['-q', '-D', device, '-f', 'S16_LE', '-c', '2', '-r', '48000', '-t', 'raw',
        '--period-time=50000', '--buffer-time=400000'], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      errText = e.message;
      return failed();
    }
    mine.child.stdout.on('data', function (chunk) {
      if (capture !== mine) return;
      mine.heard = true;
      captureFailedAt = 0;
      // A chunk can end inside a sample; the pipe hands over whole periods, and a wrong peak only delays a pause.
      if (peakOver(chunk, QUIET_PEAK)) soundAt = opts.now();
      update();
    });
    mine.child.stdout.on('error', function () { });
    mine.child.stderr.on('data', function (d) { if (errText.length < 400) errText += d.toString('utf8'); });
    mine.child.on('error', function (e) { errText = errText || e.message; failed(); });
    mine.child.on('exit', failed);
  });
}

function stopCapture() {
  var c = capture;
  capture = null;
  if (c && c.child) c.child.kill('SIGTERM');
}

function tick() {
  startCapture();
  update();
}

function setConnected(on) {
  if (on === connected) return;
  connected = on;
  if (on) {
    captureFailedAt = 0;
    volumeSub = opts.subscribe('com.webos.service.audio/master/getVolume', { subscribe: true }, {
      message: function (r) {
        var vs = r && r.volumeStatus;
        if (!vs) return;
        if (vs.soundOutput !== output) changedAt = opts.now();
        output = vs.soundOutput || '';
        muted = vs.muteStatus === true || vs.volume === 0;
        update();
      }
    });
    volumeSub.start();
    ticker = setInterval(tick, 1000);
    return tick();
  }
  volumeSub.stop();
  volumeSub = null;
  clearInterval(ticker);
  stopCapture();
  playing = muted = false;
  output = '';
}

function onStatus(r) {
  if (!r || r.returnValue === false) {
    // The Bluetooth service refuses a subscription while it is starting.
    setConnected(false);
    statusSub.stop();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () { if (statusSub) statusSub.start(); }, RETRY_MS);
    return;
  }
  if ((r.playing === true) !== playing || (r.connected === true) !== connected) changedAt = opts.now();
  if (r.playing === true && !playing) playingSince = opts.now();
  playing = r.playing === true;
  if (!playing) stops = 0;
  setConnected(r.connected === true);
  update();
}

/**
 * The device to pause for, or '' for none.
 * @param {string} wanted
 */
function follow(wanted) {
  if (wanted === address) return;
  clearTimeout(retryTimer);
  if (statusSub) {
    // Left paused, the device would stay silent.
    if (connected && !playing && output === 'bt_soundbar') {
      luna(BLUETOOTH + 'internal/startStreaming', { address: address }, function () { });
    }
    statusSub.stop();
    statusSub = null;
    setConnected(false);
  }
  address = wanted;
  if (!address) return;
  statusSub = opts.subscribe(BLUETOOTH + 'getStatus', { address: address, subscribe: true }, { message: onStatus });
  statusSub.start();
}

module.exports = { init: init, follow: follow };
