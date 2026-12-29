/**
 * test/test-speakerblock.js - Block TV speakers: an output that uses them is
 * changed to connected Bluetooth or the headphone jack, and left alone when off
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var block = require('../server/lib/speakerblock');

console.log('Running test-speakerblock.js ...');

var output = 'tv_speaker', connected = false, refuse = 0, writes = [], groupUsers = 0;
var config = {};
var audio = { onReply: null };
function report() {
  if (groupUsers && audio.onReply) audio.onReply({ returnValue: true, volumeStatus: { soundOutput: output } });
}
function choose(id) { output = id; writes = []; report(); }
block.init({
  config: config,
  retryMs: 0,
  luna: function (uri, payload, cb) {
    if (/getSystemSettings$/.test(uri)) return cb({ returnValue: true, settings: { soundOutput: output } });
    writes.push(payload.settings.soundOutput);
    if (refuse) { refuse--; return cb({ returnValue: false }); }
    output = payload.settings.soundOutput;
    cb({ returnValue: true });
    report();
  },
  liveState: {
    groups: { audio: audio },
    startGroup: function () { groupUsers++; report(); },
    stopGroup: function () { groupUsers--; }
  },
  btAudio: { list: function (cb) { cb({ ok: true, devices: [{ state: connected ? 'connected' : 'disconnected' }] }); } }
});

// 1. Off: nothing watched, nothing changed, every output offered
block.start();
assert.strictEqual(groupUsers, 0);
assert.deepEqual(block.allowed(['tv_speaker', 'headphone']), ['tv_speaker', 'headphone']);

// 2. Switched on: off the speakers at once, and they are no longer offered
config.blockSpeakers = true;
block.changed(function (r) { assert.strictEqual(r.ok, true); });
assert.strictEqual(output, 'headphone');
assert.deepEqual(block.allowed(['tv_speaker', 'tv_external_speaker', 'external_arc', 'bt_soundbar',
  'tv_speaker_bluetooth', 'headphone', 'tv_speaker_headphone']), ['external_arc', 'bt_soundbar', 'headphone']);

// 3. Every output with the speakers is changed, any other is left alone
['tv_speaker', 'tv_external_speaker', 'tv_speaker_bt_surround', 'internal'].forEach(function (id) {
  choose(id);
  assert.strictEqual(output, 'headphone', id);
});
['bt_soundbar', 'external_arc', 'lineout'].forEach(function (id) {
  choose(id);
  assert.deepEqual(writes, [], id);
});

// 4. Connected Bluetooth headphones first; falling straight back, the jack
connected = true;
choose('tv_speaker');
assert.strictEqual(output, 'bt_soundbar');
choose('tv_speaker');
assert.strictEqual(output, 'headphone');
connected = false;

// 5. A refused change is tried again
refuse = 2;
choose('tv_speaker');
setTimeout(function () {
  assert.strictEqual(refuse, 0);
  assert.strictEqual(output, 'headphone');

  // 6. Switched off: the jack goes back to the speakers, Bluetooth stays
  config.blockSpeakers = false;
  block.changed(function (r) { assert.strictEqual(r.ok, true); });
  assert.strictEqual(output, 'tv_speaker');
  assert.strictEqual(groupUsers, 0);
  output = 'bt_soundbar';
  block.changed(function () {});
  assert.strictEqual(output, 'bt_soundbar');
  console.log('ALL test-speakerblock.js assertions passed!\n');
}, 50);
