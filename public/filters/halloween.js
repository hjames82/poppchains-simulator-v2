/* Halloween filter: spooky frame, spiders crawl out when you open your mouth.
 * Ported from snapchat-clone/public/filters/src/halloween.js (Jeeliz halloween_spider demo). */
PoppFilters.register('halloween', {
  label: 'Halloween',
  create: function (three, ctx, spec) {
    var maskObj = new THREE.Object3D();
    var mixers = [];
    var actions = [];
    var isAnimating = false;
    var tex = function (p) { return new THREE.TextureLoader().load(ctx.asset(p)); };
    var manager = new THREE.LoadingManager();
    var spiders = {};

    ['small_spider', 'big_spider'].forEach(function (name) {
      new THREE.JSONLoader(manager).load(ctx.asset('models/' + name + '/' + name + '.json'), function (geometry) {
        var mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
          map: tex('models/' + name + '/diffuse_spider.jpg'),
          morphTargets: true
        }));
        mesh.frustumCulled = false;
        if (name === 'small_spider') mesh.position.y -= 0.2;
        var mixer = new THREE.AnimationMixer(mesh);
        var action = mixer.clipAction(mesh.geometry.animations[0]);
        action.loop = THREE.LoopOnce;
        mixer.addEventListener('finished', function () {
          action.stop();
          action.reset();
          isAnimating = false;
        });
        mixers.push(mixer);
        actions.push(action);
        spiders[name] = mesh;
      });
    });

    var faceMesh = null;
    new THREE.BufferGeometryLoader(manager).load(ctx.asset('models/face/face.json'), function (geometry) {
      var vertexShader = [
        'uniform mat2 videoTransformMat2;',
        'varying vec2 vUVvideo;',
        'void main() {',
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '  vec4 projectedPosition0 = gl_Position;',
        '  vUVvideo = vec2(0.5,0.5) + videoTransformMat2*projectedPosition0.xy/projectedPosition0.w;',
        '}'
      ].join('\n');
      var fragmentShader = [
        'precision lowp float;',
        'uniform sampler2D samplerVideo;',
        'varying vec2 vUVvideo;',
        'void main() {',
        '  gl_FragColor = vec4(texture2D(samplerVideo, vUVvideo).rgb, 1.0);',
        '}'
      ].join('\n');
      faceMesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader: vertexShader,
        fragmentShader: fragmentShader,
        transparent: true,
        uniforms: {
          samplerVideo: { value: JeelizThreeHelper.get_threeVideoTexture() },
          videoTransformMat2: { value: spec.videoTransformMat2 }
        }
      }));
    });

    manager.onLoad = function () {
      maskObj.add(faceMesh, spiders.small_spider, spiders.big_spider);
      maskObj.scale.multiplyScalar(0.59);
      maskObj.position.z -= 0.5;
      maskObj.position.y += 0.4;
      three.faceObject.add(maskObj);
    };

    // Spooky frame drawn over the whole picture.
    var frameMaterial = new THREE.RawShaderMaterial({
      depthWrite: false,
      depthTest: false,
      transparent: true,
      vertexShader: [
        'attribute vec2 position;',
        'varying vec2 vUV;',
        'void main(void){',
        '  gl_Position = vec4(position, 0., 1.);',
        '  vUV = 0.5+0.5*position;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'precision lowp float;',
        'uniform sampler2D samplerVideo;',
        'varying vec2 vUV;',
        'void main(void){',
        '  gl_FragColor = texture2D(samplerVideo, vUV);',
        '}'
      ].join('\n'),
      uniforms: { samplerVideo: { value: tex('images/cadre_halloween.png') } }
    });
    var frameMesh = new THREE.Mesh(three.videoMesh.geometry, frameMaterial);
    frameMesh.renderOrder = 999;
    frameMesh.frustumCulled = false;
    three.scene.add(frameMesh);

    var ambient = new THREE.AmbientLight(0xffffff, 0.8);
    var spotLight = new THREE.SpotLight(0xffffff);
    spotLight.position.set(100, 1000, 100);
    three.scene.add(ambient, spotLight);

    return {
      onTrack: function (detectState, isDetected) {
        if (!isDetected) return;
        if (detectState.expressions[0] >= 0.8 && !isAnimating && actions.length) {
          isAnimating = true;
          actions.forEach(function (a) { a.reset(); a.play(); });
        }
        mixers.forEach(function (m) { m.update(0.08); });
      }
    };
  }
});
