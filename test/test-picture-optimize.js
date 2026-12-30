// Recommended picture settings and Before / After, against a TV that keeps
// its picture settings for each mode, as LG's settings service does.
var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var lgs = require('../server/lib/lgsettings');
var opt = require('../server/lib/picture-optimize');

console.log('Running test-picture-optimize.js ...');

var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picopt-'));
var CHOICES = {
  pictureMode: ['vivid', 'normal', 'eco', 'cinema', 'game', 'filmMaker', 'expert1'],
  dynamicContrast: ['off', 'low', 'medium', 'high'],
  superResolution: ['off', 'low', 'medium', 'high'],
  noiseReduction: ['off', 'low', 'medium', 'high', 'auto'],
  smoothGradation: ['off', 'low', 'medium', 'high'],
  truMotionMode: ['off', 'cinemaClear', 'natural', 'smooth', 'user']
};
var RANGES = { contrast: [0, 100], brightness: [0, 100], sharpness: [0, 50] };
var tv = {
  input: 'hdmi1',
  range: 'sdr',
  mode: 'eco',
  modes: {
    eco: { contrast: 100, brightness: 50, sharpness: 25, dynamicContrast: 'low', superResolution: 'medium', noiseReduction: 'low', smoothGradation: 'low' },
    filmMaker: { contrast: 85, brightness: 50, sharpness: 10, dynamicContrast: 'off', superResolution: 'off', noiseReduction: 'off', smoothGradation: 'off' }
  },
  modified: { eco: false, filmMaker: false },
  // Kept for the app on screen, whatever the mode.
  perApp: { truMotionMode: 'natural' },
  // As a C3 (webOS 10.3.1) described it on HDMI 1, while taking a new one.
  greyed: { pictureMode: true }
};
var writes = [];

function settingsNow() {
  var out = { pictureMode: tv.mode, pictureSettingModified: tv.modified };
  var own = tv.modes[tv.mode];
  for (var k in own) out[k] = own[k];
  return out;
}
function describe(keys) {
  return keys.map(function (k) {
    var values = CHOICES[k] ? { arrayExt: CHOICES[k].map(function (v) { return { value: v }; }) }
      : { range: { min: (RANGES[k] || [0, 100])[0], max: (RANGES[k] || [0, 100])[1] } };
    return { key: k, values: values, ui: { visible: true, active: !tv.greyed[k] } };
  });
}
function luna(uri, payload, cb) {
  if (uri === 'com.webos.applicationManager/getForegroundAppInfo') return cb({ appId: 'com.webos.app.hdmi1' });
  if (/getSystemSettingDesc$/.test(uri)) return cb({ returnValue: true, results: describe(payload.keys) });
  if (/getSystemSettings$/.test(uri)) {
    if (payload.app_id) return cb({ returnValue: true, settings: tv.perApp });
    if (payload.category !== 'picture') return cb({ returnValue: true, settings: {} });
    return cb({ returnValue: true, settings: settingsNow(), dimension: { input: tv.input, dynamicRange: tv.range, pictureMode: tv.mode } });
  }
  if (/getSystemSettingFactoryValue$/.test(uri)) return cb({ returnValue: true, settings: {} });
  assert.ok(/setSystemSettings$/.test(uri));
  writes.push(payload);
  var s = payload.settings;
  if (payload.current_app) { for (var a in s) tv.perApp[a] = s[a]; return cb({ returnValue: true }); }
  if (s.pictureMode) { tv.mode = s.pictureMode; return cb({ returnValue: true }); }
  for (var k in s) {
    if (k === 'pictureSettingModified') tv.modified = s[k];
    else tv.modes[tv.mode][k] = s[k];
  }
  cb({ returnValue: true });
}
lgs.init({ luna: luna, lunaCached: function (uri, payload, ttl, cb) { luna(uri, payload, cb); }, clearLunaCache: function () {}, stateDir: dir });
opt.init({ lgSettings: lgs, luna: luna, stateDir: dir });

function status() {
  return opt.status({ input: tv.input, dynamicRange: tv.range });
}

// 1. Optimize switches to Filmmaker Mode and turns its processing off, in a
//    write for the mode and one for each store
assert.strictEqual(status(), null);
opt.optimize(function (r) { assert.deepEqual(r, { ok: true, showing: 'after' }); });
assert.strictEqual(tv.mode, 'filmMaker');
var fm = tv.modes.filmMaker;
assert.strictEqual(fm.sharpness, 0);
assert.strictEqual(fm.smoothGradation, 'low');
assert.strictEqual(fm.contrast, 85);
assert.strictEqual(tv.perApp.truMotionMode, 'off');
assert.strictEqual(tv.modified.filmMaker, true, 'the mode is marked as adjusted, as LG\'s menu marks it');
assert.strictEqual(tv.modified.eco, false);
assert.strictEqual(writes.length, 3);
assert.deepEqual(writes[1].settings, { sharpness: 0, smoothGradation: 'low', pictureSettingModified: { eco: false, filmMaker: true } },
  'only what differs is written');
assert.deepEqual(writes[2], { category: 'picture', settings: { truMotionMode: 'off' }, current_app: true });
assert.deepEqual(tv.modes.eco.sharpness, 25, 'the mode before is left as it was');
assert.deepEqual(status(), { showing: 'after' });
console.log('  ✓ optimize sets Filmmaker Mode with its processing off');

// 2. Before puts back the mode and what is kept for the app; After returns
writes = [];
opt.show('before', function (r) { assert.deepEqual(r, { ok: true, showing: 'before' }); });
assert.strictEqual(tv.mode, 'eco');
assert.strictEqual(tv.perApp.truMotionMode, 'natural');
assert.strictEqual(tv.modified.eco, false, 'putting back what the app keeps leaves the mode before unmarked');
assert.deepEqual(writes.map(function (w) { return Object.keys(w.settings)[0]; }), ['pictureMode', 'truMotionMode']);
assert.deepEqual(status(), { showing: 'before' });
opt.show('after', function (r) { assert.strictEqual(r.ok, true); });
assert.strictEqual(tv.mode, 'filmMaker');
assert.strictEqual(tv.perApp.truMotionMode, 'off');
console.log('  ✓ Before and After switch between the two');

// 3. Optimizing again keeps the first Before, and settings LG greys out are left alone
tv.greyed.sharpness = true;
fm.sharpness = 7;
opt.optimize(function (r) { assert.strictEqual(r.ok, true); });
assert.strictEqual(fm.sharpness, 7);
opt.show('before', function () {});
assert.strictEqual(tv.mode, 'eco', 'the settings before the first optimize come back');
console.log('  ✓ optimizing again keeps the first Before, and greyed settings are left alone');

// 4. Another input or dynamic range has nothing to compare
tv.input = 'hdmi2';
assert.strictEqual(status(), null);
opt.show('after', function (r) { assert.strictEqual(r.ok, false); });
tv.input = 'hdmi1';
tv.range = 'hdr';
assert.strictEqual(status(), null);
console.log('  ✓ a comparison is for its own input and dynamic range');

// 5. HDR's reference contrast is the panel's full; a Game mode stays Game,
//    with HGIG in HDR
assert.strictEqual(opt.recommendedValues('hdr').contrast, 100);
assert.strictEqual(opt.recommendedValues('hdr').peakBrightness, undefined);
assert.strictEqual(opt.recommendedValues('hdr', 'hdrGame').hdrDynamicToneMapping, 'HGIG');
assert.strictEqual(opt.recommendedValues('hdr', 'hdrFilmMaker').hdrDynamicToneMapping, undefined);
assert.strictEqual(opt.recommendedValues('sdr', 'game').hdrDynamicToneMapping, undefined);
assert.strictEqual(opt.recommendedMode({ value: 'hdrGame', choices: [{ value: 'hdrFilmMaker' }, { value: 'hdrGame' }] }), 'hdrGame');
assert.strictEqual(opt.recommendedMode({ value: 'dolbyHdrVivid', choices: [{ value: 'dolbyHdrCinemaBright' }, { value: 'dolbyHdrCinema' }] }), 'dolbyHdrCinema');
console.log('  ✓ HDR and Game get their own, HGIG for HDR Game');

fs.rmSync(dir, { recursive: true, force: true });
console.log('test-picture-optimize.js passed');
