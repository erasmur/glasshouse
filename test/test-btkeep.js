/**
 * test/test-btkeep.js - Keep connected: a kept device is connected again while
 * the TV is on, not after a disconnect by hand, and takes the sound once
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var keep = require('../server/lib/btkeep');

console.log('Running test-btkeep.js ...');

var PHONES = 'a8:e6:e8:ec:fc:91';
var realSetTimeout = global.setTimeout, realSetInterval = global.setInterval;
global.setTimeout = global.setInterval = function () { return {}; };

var state = 'disconnected', output = 'headphone', connects = 0, accepted = 0;
var power = { systemOn: true }, onChange = null, config = {};
keep.init({
  config: config,
  luna: function (uri, payload, cb) {
    if (/getSystemSettings$/.test(uri)) return cb({ settings: { soundOutput: output } });
    if (/setSystemSettings$/.test(uri)) output = payload.settings.soundOutput;
    if (/notifyUserSelection$/.test(uri)) accepted++;
    cb({ returnValue: true });
  },
  liveState: { state: { snapshot: function () { return { power: power }; }, onChange: function (fn) { onChange = fn; } } },
  btAudio: {
    list: function (cb) { cb({ ok: true, devices: [{ address: PHONES, name: 'Phones', state: state }] }); },
    act: function (action, address, cb) {
      assert.strictEqual(action, 'connect');
      assert.strictEqual(address, PHONES);
      connects++;
      cb(202, { ok: true });
    }
  }
});
keep.start();

// 1. Off, or with the TV off: nothing
keep.check();
config.keepBluetooth = PHONES.toUpperCase();
power.systemOn = false;
keep.check();
assert.strictEqual(connects, 0);

// 2. On: connected again, and the sound taken once
power.systemOn = true;
keep.check();
assert.strictEqual(connects, 1);
state = 'connected';
keep.check();
assert.strictEqual(output, 'bt_soundbar');
assert.strictEqual(accepted, 1);
output = 'headphone';
keep.check();
assert.strictEqual(output, 'headphone', 'an output chosen later is left alone');
assert.strictEqual(connects, 1);

// 3. A disconnect by hand pauses it, even read back before the device has gone
keep.asked('disconnect', PHONES);
keep.check();
state = 'disconnected';
keep.check();
assert.strictEqual(connects, 1);

// 4. Until the TV is next switched on
onChange({ group: 'power', key: 'systemOn', value: true });
keep.check();
assert.strictEqual(connects, 2);

// 5. Or it is connected by hand
keep.asked('disconnect', PHONES);
keep.check();
assert.strictEqual(connects, 2);
state = 'connected';
keep.check();
state = 'disconnected';
keep.check();
assert.strictEqual(connects, 3);

// 6. HDMI ARC keeps the sound
state = 'connected';
output = 'external_arc';
keep.check();
assert.strictEqual(output, 'external_arc');

global.setTimeout = realSetTimeout;
global.setInterval = realSetInterval;
console.log('ALL test-btkeep.js assertions passed!\n');
