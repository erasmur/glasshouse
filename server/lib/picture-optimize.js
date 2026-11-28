/*
 * Recommended picture settings for the picture on screen, and a switch back
 * and forth between them and the settings they replaced.
 *
 * Recommended is the picture as it was mastered: Filmmaker Mode where the TV
 * offers it for what is on screen, else Cinema, else ISF Expert (Bright), with
 * LG's own processing off and the mode's reference levels. OLED Light, gamma
 * and colour temperature stay the mode's own: the room's light decides the
 * first, and LG greys out the others in Filmmaker Mode. A Game picture mode is
 * kept, for its low input lag, and in HDR gets HGIG, which leaves tone mapping
 * to a console or PC calibrated for the panel. White balance and colour management are a
 * calibration's and are left alone.
 *
 * What was replaced is kept in picture-compare.json with the input and dynamic
 * range it belongs to, so Before and After apply to that picture only.
 *
 * Strict ES5 for node 0.12 on webOS 4.
 */
var path = require('path');
var util = require('./util');
var msg = require('./say').msg;

/** @type {typeof import('./lgsettings')} */
var lgSettings = null;
var luna = null;
var stateFile = null;
var busy = false;

// Off, or at LG's reference level, in every picture mode.
var REFERENCE = {
  dynamicContrast: 'off',
  dynamicColor: 'off',
  expressionEnhancer: 'off',
  superResolution: 'off',
  noiseReduction: 'off',
  mpegNoiseReduction: 'off',
  // Low, not off: it hides banding in streamed video without softening detail.
  smoothGradation: 'low',
  sharpness: 0,
  brightness: 50,
  color: 50,
  tint: 0,
  skinColor: 0,
  skyColor: 0,
  grassColor: 0,
  eyeComfortMode: false,
  truMotionMode: 'off',
  realCinema: true,
  motionPro: false,
  motionProOLED: 'off'
};
// SDR is mastered for Rec. 709 at LG's Filmmaker contrast of 85; HDR uses the
// panel's full contrast and its own peak brightness and gamut.
var SDR = { contrast: 85, peakBrightness: 'off', colorGamut: 'auto' };
var HDR = { contrast: 100 };

function init(opts) {
  lgSettings = opts.lgSettings;
  luna = opts.luna;
  stateFile = path.join(opts.stateDir || '/var/lib/tvweb', 'picture-compare.json');
}

function readState() {
  var s = util.readJson(stateFile, null);
  return s && typeof s === 'object' && s.before && s.after ? s : null;
}

// The comparison kept for this picture: the same input and dynamic range.
function stateFor(dimension) {
  var s = readState();
  if (!s || !dimension || s.input !== dimension.input || s.dynamicRange !== dimension.dynamicRange) return null;
  return s;
}

// What the dashboard shows: which of the two is on, for the picture on screen.
function status(dimension) {
  var s = stateFor(dimension);
  return s ? { showing: s.showing === 'before' ? 'before' : 'after' } : null;
}

function rowValue(r) { return r.type === 'switch' ? r.on : r.value; }

function byId(rows) {
  var out = {};
  rows.forEach(function (r) { out[r.id] = r; });
  return out;
}

// The picture mode to use from those the TV offers now.
function recommendedMode(modeRow) {
  var current = modeRow.value;
  if (/game/i.test(current)) return current;
  var offered = (modeRow.choices || []).map(function (c) { return c.value; });
  var tests = [/filmmaker/i, /^(hdr|dolbyHdr)?cinema$/i, /^expert1$/];
  for (var i = 0; i < tests.length; i++) {
    for (var j = 0; j < offered.length; j++) if (tests[i].test(offered[j])) return offered[j];
  }
  return current;
}

// The recommended value of each setting the TV offers, for a dynamic range
// and the picture mode to be used.
function recommendedValues(dynamicRange, mode) {
  var out = {};
  var k;
  for (k in REFERENCE) out[k] = REFERENCE[k];
  var extra = dynamicRange === 'sdr' ? SDR : HDR;
  for (k in extra) out[k] = extra[k];
  if (dynamicRange !== 'sdr' && /game/i.test(mode || '')) out.hdrDynamicToneMapping = 'HGIG';
  return out;
}

function readPicture(cb) {
  // A reading a millisecond old, so the mode just set is the one read.
  lgSettings.collect('picture', function (r) {
    var rows = r.rows || [];
    var mode = rows.filter(function (x) { return x.id === 'pictureMode'; })[0];
    cb(mode ? { rows: byId(rows), mode: mode, dimension: r.dimensions.picture || {} } : null);
  }, 1);
}

/*
 * Puts a picture as kept: its mode first, since the TV keeps the others for
 * each mode, then each setting that differs and can be changed now.
 */
function applySnapshot(snap, cb) {
  readPicture(function (pic) {
    if (!pic) return cb({ ok: false, error: msg('srv.picOpt.unreadable', 'The picture settings could not be read.') });
    if (pic.mode.value === snap.mode) return values(pic);
    if (pic.dimension.input === 'gallery') {
      return cb({ ok: false, error: msg('srv.lgs.galleryLocked', 'The picture is locked while Gallery is on screen.') });
    }
    // Written as the Control tab writes it, not through the Picture tab's row:
    // a C3 (webOS 10.3.1) described the picture mode as inactive on HDMI 1 in
    // SDR and still took a new one.
    luna('com.webos.service.settings/setSystemSettings', { category: 'picture', settings: { pictureMode: snap.mode } }, function (w) {
      if (!(w && w.returnValue)) return cb({ ok: false, error: msg('srv.lgs.refused', 'The TV did not take the change.') });
      readPicture(function (now) {
        if (!now) return cb({ ok: false, error: msg('srv.picOpt.unreadable', 'The picture settings could not be read.') });
        values(now);
      });
    });
  });
  function values(pic) {
    var change = {};
    Object.keys(snap.values).forEach(function (id) {
      var r = pic.rows[id];
      if (r && r.active !== false && rowValue(r) !== snap.values[id]) change[id] = snap.values[id];
    });
    lgSettings.setPicture(change, cb);
  }
}

// Applies the recommended settings, keeping those they replace.
function optimize(cb) {
  if (busy) return cb({ ok: false, error: msg('srv.picOpt.busy', 'The picture is already being changed.') });
  busy = true;
  function done(r) { busy = false; cb(r); }
  readPicture(function (pic) {
    if (!pic) return done({ ok: false, error: msg('srv.picOpt.unreadable', 'The picture settings could not be read.') });
    var dim = pic.dimension;
    var mode = recommendedMode(pic.mode);
    var target = recommendedValues(dim.dynamicRange, mode);
    // Optimizing again while After is on keeps the first Before.
    var kept = stateFor(dim);
    var before;
    if (kept && kept.showing !== 'before') before = kept.before;
    else {
      before = { mode: pic.mode.value, values: {} };
      Object.keys(target).forEach(function (id) {
        var r = pic.rows[id];
        if (r && r.active !== false) before.values[id] = rowValue(r);
      });
    }
    var after = { mode: mode, values: target };
    applySnapshot(after, function (r) {
      if (!r.ok) return done(r);
      var state = { input: dim.input, dynamicRange: dim.dynamicRange, before: before, after: after, showing: 'after' };
      try { util.writeJsonAtomic(stateFile, state); } catch (e) {
        console.log('picture-optimize: could not keep the settings before: ' + e.message);
      }
      done({ ok: true, showing: 'after' });
    });
  });
}

// which: 'before' or 'after', for the picture on screen.
function show(which, cb) {
  if (which !== 'before' && which !== 'after') return cb({ ok: false, error: 'before or after' });
  if (busy) return cb({ ok: false, error: msg('srv.picOpt.busy', 'The picture is already being changed.') });
  busy = true;
  function done(r) { busy = false; cb(r); }
  readPicture(function (pic) {
    var s = pic && stateFor(pic.dimension);
    if (!s) return done({ ok: false, error: msg('srv.picOpt.none', 'Nothing to compare for the picture on screen.') });
    applySnapshot(s[which], function (r) {
      if (!r.ok) return done(r);
      s.showing = which;
      try { util.writeJsonAtomic(stateFile, s); } catch (e) {
        console.log('picture-optimize: could not record ' + which + ': ' + e.message);
      }
      done({ ok: true, showing: which });
    });
  });
}

module.exports = {
  init: init,
  status: status,
  optimize: optimize,
  show: show,
  recommendedMode: recommendedMode,
  recommendedValues: recommendedValues
};
