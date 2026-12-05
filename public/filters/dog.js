/* Dog filter: ears, nose and a tongue that pops out when you open your mouth.
 * Ported from snapchat-clone/public/filters/src/dog.js (Jeeliz dog_face demo). */
PoppFilters.register('dog', {
  label: 'Dog',
  create: function (three, ctx) {
    var dogObj = new THREE.Object3D();
    var earMesh = null;
    var noseMesh = null;
    var tongueMesh = null;
    var mixer = null;
    var action = null;
    var isLoaded = false;
    var isOverThreshold = false;
    var isUnderThreshold = true;
    var isAnimating = false;
    var isOpaque = false;
    var isTongueOut = false;
    var isAnimationOver = false;
    var tex = function (p) { return new THREE.TextureLoader().load(ctx.asset(p)); };

    var manager = new THREE.LoadingManager();
    new THREE.BufferGeometryLoader(manager).load(ctx.asset('models/dog/dog_ears.json'), function (geometry) {
      var mat = new THREE.FlexMaterial({
        map: tex('models/dog/texture_ears.jpg'),
        flexMap: tex('models/dog/flex_ears_256.jpg'),
        alphaMap: tex('models/dog/alpha_ears_256.jpg'),
        transparent: true,
        opacity: 1,
        bumpMap: tex('models/dog/normal_ears.jpg'),
        bumpScale: 0.0075,
        shininess: 1.5,
        specular: 0xffffff
      });
      earMesh = new THREE.Mesh(geometry, mat);
      earMesh.scale.multiplyScalar(0.025);
      earMesh.position.setY(-0.3);
      earMesh.frustumCulled = false;
      earMesh.renderOrder = 10000;
      earMesh.material.opacity.value = 1;
    });
    new THREE.BufferGeometryLoader(manager).load(ctx.asset('models/dog/dog_nose.json'), function (geometry) {
      var mat = new THREE.MeshPhongMaterial({
        map: tex('models/dog/texture_nose.jpg'),
        shininess: 1.5,
        specular: 0xffffff,
        bumpMap: tex('models/dog/normal_nose.jpg'),
        bumpScale: 0.005
      });
      noseMesh = new THREE.Mesh(geometry, mat);
      noseMesh.scale.multiplyScalar(0.018);
      noseMesh.position.setY(-0.05);
      noseMesh.position.setZ(0.15);
      noseMesh.frustumCulled = false;
      noseMesh.renderOrder = 10000;
    });
    new THREE.JSONLoader(manager).load(ctx.asset('models/dog/dog_tongue.json'), function (geometry) {
      geometry.computeMorphNormals();
      var mat = new THREE.FlexMaterial({
        map: tex('models/dog/dog_tongue.jpg'),
        flexMap: tex('models/dog/flex_tongue_256.png'),
        alphaMap: tex('models/dog/tongue_alpha_256.jpg'),
        transparent: true,
        morphTargets: true,
        opacity: 1
      });
      tongueMesh = new THREE.Mesh(geometry, mat);
      tongueMesh.material.opacity.value = 0;
      tongueMesh.scale.multiplyScalar(2);
      tongueMesh.position.setY(-0.28);
      tongueMesh.frustumCulled = false;
      tongueMesh.visible = false;
      mixer = new THREE.AnimationMixer(tongueMesh);
      action = mixer.clipAction(tongueMesh.geometry.animations[0]);
      action.noLoop = true;
      action.play();
    });
    manager.onLoad = function () {
      dogObj.add(earMesh, noseMesh, tongueMesh);
      three.faceObject.add(dogObj);
      isLoaded = true;
    };

    var ambient = new THREE.AmbientLight(0xffffff, 0.8);
    var dirLight = new THREE.DirectionalLight(0xffffff, 0.5);
    dirLight.position.set(100, 1000, 1000);
    three.scene.add(ambient, dirLight);

    function animateTongue(reverse) {
      tongueMesh.visible = true;
      if (reverse) {
        action.timeScale = -1;
        action.paused = false;
        ctx.setTimeout(function () {
          action.paused = true;
          isOpaque = false;
          isTongueOut = false;
          isAnimating = false;
          isAnimationOver = true;
          new TWEEN.Tween(tongueMesh.material.opacity).to({ value: 0 }, 150).start();
        }, 150);
      } else {
        action.timeScale = 1;
        action.reset();
        action.paused = false;
        new TWEEN.Tween(tongueMesh.material.opacity)
          .to({ value: 1 }, 100)
          .onComplete(function () {
            isOpaque = true;
            ctx.setTimeout(function () {
              action.paused = true;
              isAnimating = false;
              isTongueOut = true;
              isAnimationOver = true;
            }, 150);
          })
          .start();
      }
    }

    var euler = new THREE.Euler();
    return {
      onTrack: function (detectState, isDetected) {
        if (isDetected && isLoaded) {
          [[earMesh, 0.1], [tongueMesh, 0.3]].forEach(function (pair) {
            var mesh = pair[0];
            if (mesh && mesh.material.set_amortized) {
              mesh.material.set_amortized(
                mesh.getWorldPosition(new THREE.Vector3()),
                mesh.getWorldScale(new THREE.Vector3()),
                mesh.getWorldQuaternion(euler),
                false,
                pair[1]
              );
            }
          });
          var mouth = detectState.expressions[0];
          if (mouth >= 0.85 && !isOverThreshold) {
            isOverThreshold = true;
            isUnderThreshold = false;
            isAnimationOver = false;
          }
          if (mouth <= 0.1 && !isUnderThreshold) {
            isOverThreshold = false;
            isUnderThreshold = true;
            isAnimationOver = false;
          }
          if (isOverThreshold && !isAnimating && !isAnimationOver) {
            isAnimating = true;
            animateTongue(isTongueOut);
          }
        }
        TWEEN.update();
        if (isOpaque && mixer) mixer.update(0.16);
      },
      dispose: function () {
        TWEEN.removeAll();
      }
    };
  }
});
