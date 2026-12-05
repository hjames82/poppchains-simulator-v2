/* Liberty filter: Statue of Liberty crown and face tint, up to 4 faces.
 * Ported from snapchat-clone/public/filters/src/liberty.js (Jeeliz multiLiberty demo). */
PoppFilters.register('liberty', {
  label: 'Liberty',
  maxFaces: 4,
  create: function (three, ctx) {
    function addFaceMesh(mesh) {
      mesh.frustumCulled = false;
      mesh.scale.multiplyScalar(0.37);
      mesh.position.set(0, 0.25, 0.5);
      three.faceObjects.forEach(function (faceObject) { faceObject.add(mesh.clone()); });
    }
    new THREE.BufferGeometryLoader().load(ctx.asset('liberty.json'), function (geometry) {
      JeelizThreeHelper.sortFaces(geometry, 'z', true);
      var mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({
        color: 0xadd7bf,
        alphaMap: new THREE.TextureLoader().load(ctx.asset('libertyAlphaMapSoft512.png')),
        transparent: true,
        premultipliedAlpha: true
      }));
      mesh.renderOrder = 2;
      addFaceMesh(mesh);
    });
    new THREE.BufferGeometryLoader().load(ctx.asset('libertyFaceMask.json'), function (geometry) {
      JeelizThreeHelper.sortFaces(geometry, 'z', true);
      var mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: 0x5da0a0,
        transparent: true,
        side: THREE.DoubleSide,
        premultipliedAlpha: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.SrcColorFactor,
        blendDst: THREE.OneFactor,
        blendEquation: THREE.AddEquation
      }));
      mesh.renderOrder = 1;
      addFaceMesh(mesh);
    });
    var ambient = new THREE.AmbientLight(0xffffff, 0.5);
    var dirLight = new THREE.DirectionalLight(0xffffee, 0.7);
    dirLight.position.set(0, 0.05, 1);
    three.scene.add(ambient, dirLight);
    return {};
  }
});
