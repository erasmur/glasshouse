/**
 * test/test-btidle.js - Keep connected: the Bluetooth stream is paused while
 * the TV is silent or muted, and started again with the sound
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var EventEmitter = require('events').EventEmitter;
var idle = require('../server/lib/btidle');

console.log('Running test-btidle.js ...');

var PHONES = 'a8:e6:e8:ec:fc:91';
var C3 = '00-10: lg115x.10 lg115x-codec-dai.10-10 :  : capture 1\n00-12: lg115x.12 lg115x-codec-dai.12-12 :  : capture 1\n';
var realSetInterval = global.setInterval, realClearInterval = global.clearInterval;
var realSetTimeout = global.setTimeout;
var tick = null, later = null;
global.setInterval = function (fn) { tick = fn; return {}; };
global.clearInterval = function () { tick = null; };
global.setTimeout = function (fn) { later = fn; return {}; };

var now = 1000000, stuck = false, sent = [], subs = {}, recorder = null, recorders = 0, args = null;
var realError = console.error, errors = 0;
console.error = function () { errors++; };

function status(connected, playing) { subs.getStatus.message({ returnValue: true, connected: connected, playing: playing }); }
function volume(output, mute, level) {
  subs.getVolume.message({ returnValue: true, volumeStatus: { soundOutput: output, muteStatus: mute, volume: level === undefined ? 20 : level } });
}
function hear(peak, ms) {
  for (var t = 0; t < ms; t += 50) {
    now += 50;
    var chunk = new Buffer(9600);
    chunk.fill(0);
    chunk.writeInt16LE(peak, 64);
    recorder.stdout.emit('data', chunk);
  }
}
// The commands since the last look, with the state each one brings.
function commands() {
  var out = sent;
  sent = [];
  return out.join(' ');
}

idle.init({
  now: function () { return now; },
  launch: function (fn) { fn(); },
  readPcmList: function () { return C3; },
  spawn: function (cmd, a) {
    recorder = new EventEmitter();
    recorder.stdout = new EventEmitter();
    recorder.stderr = new EventEmitter();
    recorder.kill = function () { recorder.killed = true; };
    recorders++;
    args = a;
    return recorder;
  },
  subscribe: function (uri, payload, handlers) {
    var name = uri.split('/').pop();
    return {
      start: function () { subs[name] = handlers; },
      stop: function () { delete subs[name]; }
    };
  },
  luna: function (uri, payload, cb) {
    assert.strictEqual(payload.address, PHONES);
    var method = uri.split('/').pop();
    sent.push(method);
    cb({ returnValue: true });
    if (!stuck) status(true, method === 'startStreaming');
  }
});

// 1. Nothing runs without a kept device, or while it is not connected
idle.follow('');
assert.deepEqual(subs, {});
idle.follow(PHONES);
status(false, false);
assert.strictEqual(recorders, 0);

// 2. Connected and silent: paused after five seconds, not at once
status(true, true);
volume('bt_soundbar', false);
assert.strictEqual(args[args.indexOf('-D') + 1], 'hw:0,12', "LG's own stream needs the first capture device");
hear(0, 4000);
assert.strictEqual(commands(), '');
hear(1, 2000);
assert.strictEqual(commands(), 'stopStreaming');
hear(0, 60000);
assert.strictEqual(commands(), '');

// 3. The first sound starts it, and a short gap does not pause it
hear(300, 50);
assert.strictEqual(commands(), 'startStreaming');
hear(300, 3000);
hear(0, 3000);
hear(300, 3000);
assert.strictEqual(commands(), '');

// 4. A mute pauses it with the sound still running, and unmuting starts it
volume('bt_soundbar', true);
assert.strictEqual(commands(), 'stopStreaming');
hear(300, 2000);
assert.strictEqual(commands(), '');
volume('bt_soundbar', false);
assert.strictEqual(commands(), 'startStreaming');

now += 2000;
volume('bt_soundbar', false, 0);
assert.strictEqual(commands(), 'stopStreaming', 'volume 0 is a mute');
now += 2000;
volume('bt_soundbar', false, 1);
assert.strictEqual(commands(), 'startStreaming');

// 5. A stream LG starts again in silence gets its five seconds
hear(0, 6000);
assert.strictEqual(commands(), 'stopStreaming');
status(true, true);
hear(0, 4000);
assert.strictEqual(commands(), '');
hear(0, 2000);
assert.strictEqual(commands(), 'stopStreaming');

// 6. Sound going to another output does not start it
volume('external_arc', false);
hear(300, 2000);
assert.strictEqual(commands(), '');
volume('bt_soundbar', false);
assert.strictEqual(commands(), '', 'LG starts the stream itself when the sound comes back to it');
hear(300, 2000);
assert.strictEqual(commands(), 'startStreaming');

// 7. With the capture gone the stream runs, and the capture is tried again later
hear(0, 6000);
assert.strictEqual(commands(), 'stopStreaming');
now += 2000;
recorder.emit('exit', 1);
assert.strictEqual(commands(), 'startStreaming');
tick();
assert.strictEqual(recorders, 1);
now += 10000;
tick();
assert.strictEqual(recorders, 2);
recorder.emit('exit', 1);
assert.strictEqual(errors, 1, 'a capture that keeps failing is logged once');
now += 10000;
tick();

// 8. A capture that has not answered yet changes nothing
status(true, false);
now += 2000;
tick();
assert.strictEqual(commands(), '');
hear(0, 6000);
assert.strictEqual(commands(), '');

// 9. Disconnected: the capture ends
var last = recorder;
status(false, false);
assert.strictEqual(last.killed, true);
assert.strictEqual(tick, null);
assert.strictEqual(subs.getVolume, undefined);

// 10. A refused subscription is made again
subs.getStatus.message({ returnValue: false, errorText: 'not ready' });
assert.strictEqual(subs.getStatus, undefined);
later();
assert.ok(subs.getStatus);

// 11. Stops without effect: one reconnect, not one after another
status(true, true);
volume('bt_soundbar', false);
stuck = true;
hear(0, 60000);
assert.strictEqual(commands(), 'stopStreaming stopStreaming stopStreaming disconnect');
stuck = false;
status(false, false);

// 12. A slow start that LG interrupts with its own is not sent twice
status(true, true);
volume('bt_soundbar', false);
hear(0, 6000);
assert.strictEqual(commands(), 'stopStreaming');
stuck = true;
hear(300, 3000);
status(true, true);
hear(300, 150);
status(true, false);
hear(300, 1000);
status(true, true);
hear(300, 6000);
assert.strictEqual(commands(), 'startStreaming');
stuck = false;
status(false, false);

// 13. No longer kept while paused: the stream is started first
status(true, true);
volume('bt_soundbar', false);
hear(0, 6000);
assert.strictEqual(commands(), 'stopStreaming');
var stop = sent;
idle.init({ luna: function (uri) { stop.push(uri.split('/').pop()); } });
idle.follow('');
assert.strictEqual(stop.join(' '), 'startStreaming');
assert.deepEqual(subs, {});

console.error = realError;
global.setInterval = realSetInterval;
global.clearInterval = realClearInterval;
global.setTimeout = realSetTimeout;
console.log('ALL test-btidle.js assertions passed!\n');
