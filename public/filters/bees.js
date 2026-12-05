/* Bees filter: honey glasses with bees flying around your head.
 * Ported from snapchat-clone/public/filters/src/bees.js (Jeeliz miel_pops demo). */
PoppFilters.register('bees', {
  label: 'Bees',
  create: function (three, ctx) {
    var NUMBER_BEES = 8;
    var SCALE = 0.0067;
    var glassesObj = new THREE.Object3D();
    var mixers = [];
    var tex = function (p) { return new THREE.TextureLoader().load(ctx.asset(p)); };
    var meshes = {};

    function loadPart(manager, key, file, material) {
      new THREE.BufferGeometryLoader(manager).load(ctx.asset('models/glasses/' + file), function (geometry) {
        var mesh = new THREE.Mesh(geometry, material);
        mesh.scale.multiplyScalar(SCALE);
        mesh.frustumCulled = false;
        mesh.renderOrder = 10000;
        meshes[key] = mesh;
      });
    }

    var manager = new THREE.LoadingManager();
    loadPart(manager, 'frame', 'frame.json', new THREE.MeshPhongMaterial({
      color: 0x000000, shininess: 2, specular: 0xffffff, transparent: true
    }));
    loadPart(manager, 'lenses', 'lenses.json', new THREE.MeshBasicMaterial({
      map: tex('models/glasses/texture_mp.jpg')
    }));
    loadPart(manager, 'branches', 'branches.json', new THREE.MeshBasicMaterial({
      alphaMap: tex('models/glasses/alpha_branches.jpg'),
      map: tex('models/glasses/textureBlack.jpg'),
      transparent: true
    }));
    loadPart(manager, 'deco', 'deco.json', new THREE.MeshBasicMaterial({ color: 0xffffff }));
    manager.onLoad = function () {
      glassesObj.add(meshes.branches, meshes.frame, meshes.lenses, meshes.deco);
      glassesObj.scale.multiplyScalar(1.1);
      glassesObj.position.setY(0.05);
      glassesObj.position.setZ(0.25);
      three.faceObject.add(glassesObj);
    };

    function animateFly(mesh, theta, sign) {
      ctx.setInterval(function () {
        var x = mesh.position.x;
        var y = mesh.position.y;
        var z = mesh.position.z;
        mesh.position.set(
          x * Math.cos(theta) + z * Math.sin(theta),
          (y * Math.cos(theta) + x * Math.sin(theta)) * 0.96 + 0.05,
          z * Math.cos(theta) - x * Math.sin(theta)
        );
        mesh.rotation.set(
          -(x * Math.cos(theta) + z * Math.sin(theta)) * sign,
          -(y * Math.cos(theta) + z * Math.sin(theta)) * sign,
          -(z * Math.cos(theta) - x * Math.sin(theta)) * sign
        );
      }, 16);
    }

    new THREE.JSONLoader().load(ctx.asset('models/bee/bee.json'), function (geometry) {
      var material = new THREE.MeshLambertMaterial({
        map: tex('models/bee/texture_bee.jpg'),
        transparent: true,
        morphTargets: true
      });
      var beeMesh = new THREE.Mesh(geometry, material);
      var beesObj = new THREE.Object3D();
      for (var i = 1; i < NUMBER_BEES; i++) {
        var sign = i % 2 === 0 ? 1 : -1;
        var bee = beeMesh.clone();
        bee.position.set(Math.random() * 1.5 - 0.75, Math.random() * 2, Math.random() * 0.5 - 0.25);
        bee.scale.multiplyScalar(0.1);
        animateFly(bee, sign * ((i + 1) * 0.005 + 0.01), sign);
        var holder = new THREE.Object3D();
        holder.add(bee);
        var mixer = new THREE.AnimationMixer(bee);
        var action = mixer.clipAction(bee.geometry.animations[0]);
        mixers.push(mixer);
        (function (a, delay) {
          ctx.setTimeout(function () { a.play(); }, delay);
        })(action, i * 33);
        beesObj.add(holder);
      }
      three.faceObject.add(beesObj);
    });

    var ambient = new THREE.AmbientLight(0xffffff, 1);
    var dirLight = new THREE.DirectionalLight(0xffffff);
    dirLight.position.set(100, 1000, 100);
    three.scene.add(ambient, dirLight);

    return {
      onTrack: function () {
        mixers.forEach(function (m) { m.update(0.16); });
      }
    };
  }
});
