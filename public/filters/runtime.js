/* Popp Chains filter runtime.
 * Wraps the Jeeliz FaceFilter API so the React app can start, switch and stop
 * face filters on one canvas. Filters register themselves with
 * PoppFilters.register(name, definition) (see the other files in this folder).
 *
 * definition = {
 *   label: 'Dog',
 *   maxFaces: 1,                         // optional
 *   create(three, ctx) -> instance       // called once Jeeliz + THREE are ready
 * }
 * instance = { camera?, onTrack?(detectState, isDetected), dispose?() }
 */
(function () {
  'use strict';

  var NNC_PATH = './vendor/jeeliz/neuralNets/';
  var registry = {};
  var order = [];
  var active = null; // { name, instance, timers }
  var running = false;
  var renderListeners = [];
  var opQueue = Promise.resolve();

  function makeContext(name, timers) {
    return {
      asset: function (path) {
        return './filters/assets/' + name + '/' + path;
      },
      setInterval: function (fn, ms) {
        var id = window.setInterval(fn, ms);
        timers.push(function () { window.clearInterval(id); });
        return id;
      },
      setTimeout: function (fn, ms) {
        var id = window.setTimeout(fn, ms);
        timers.push(function () { window.clearTimeout(id); });
        return id;
      }
    };
  }

  function disposeActive() {
    if (!active) return;
    try {
      active.timers.forEach(function (clear) { clear(); });
      if (active.instance && active.instance.dispose) active.instance.dispose();
    } catch (e) {
      console.warn('[PoppFilters] dispose error', e);
    }
    active = null;
  }

  function doStop() {
    disposeActive();
    if (!running) return Promise.resolve();
    running = false;
    return Promise.resolve(window.JEELIZFACEFILTER.destroy()).catch(function () {});
  }

  function doStart(options) {
    var def = registry[options.filter];
    if (!def) return Promise.reject(new Error('Unknown filter: ' + options.filter));

    return doStop()
      .then(function () {
        return options.deviceId ? options.deviceId : frontCameraId();
      })
      .then(function (deviceId) {
      return new Promise(function (resolve, reject) {
        var timers = [];
        var videoSettings = {
          idealWidth: options.width,
          idealHeight: options.height,
          maxWidth: 1920,
          maxHeight: 1920
        };
        if (deviceId) videoSettings.deviceId = deviceId;

        window.JEELIZFACEFILTER.init({
          canvasId: options.canvasId,
          NNCPath: NNC_PATH,
          maxFacesDetected: def.maxFaces || 1,
          followZRot: true,
          videoSettings: videoSettings,
          callbackReady: function (errCode, spec) {
            if (errCode) {
              reject(new Error(String(errCode)));
              return;
            }
            running = true;
            try {
              var three = window.JeelizThreeHelper.init(spec);
              var instance = def.create(three, makeContext(options.filter, timers), spec) || {};
              if (!instance.camera) instance.camera = window.JeelizThreeHelper.create_camera();
              active = { name: options.filter, instance: instance, timers: timers };
              resolve({ videoElement: spec.videoElement, canvas: spec.canvasElement });
            } catch (e) {
              reject(e);
            }
          },
          callbackTrack: function (detectState) {
            if (!active) return;
            var inst = active.instance;
            if (inst.onTrack) {
              try {
                inst.onTrack(detectState, window.JeelizThreeHelper.get_isDetected());
              } catch (e) {
                console.warn('[PoppFilters] onTrack error', e);
              }
            }
            window.JeelizThreeHelper.render(detectState, inst.camera);
            for (var i = 0; i < renderListeners.length; i++) renderListeners[i](detectState);
          }
        });
      });
    });
  }

  // With no camera chosen, use the front (selfie) camera. Jeeliz falls back to any camera when its
  // size/facing constraints fail, which picked the back camera on iPhone, so pin the front one by id.
  function frontCameraId() {
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) return Promise.resolve(undefined);
    return md
      .getUserMedia({ video: { facingMode: { exact: 'user' } }, audio: false })
      .then(function (stream) {
        var track = stream.getVideoTracks()[0];
        var id = track && track.getSettings ? track.getSettings().deviceId : undefined;
        stream.getTracks().forEach(function (t) { t.stop(); });
        return id;
      })
      .catch(function () { return undefined; });
  }

  function enqueue(fn) {
    var next = opQueue.then(fn, fn);
    opQueue = next.catch(function () {});
    return next;
  }

  window.PoppFilters = {
    register: function (name, def) {
      if (!registry[name]) order.push(name);
      registry[name] = def;
    },
    list: function () {
      return order.map(function (name) {
        return { name: name, label: registry[name].label || name };
      });
    },
    /** options: { canvasId, filter, deviceId?, width, height } */
    start: function (options) {
      return enqueue(function () { return doStart(options); });
    },
    stop: function () {
      return enqueue(doStop);
    },
    current: function () {
      return active ? active.name : null;
    },
    onRender: function (fn) {
      renderListeners.push(fn);
      return function () {
        renderListeners = renderListeners.filter(function (f) { return f !== fn; });
      };
    }
  };
})();
