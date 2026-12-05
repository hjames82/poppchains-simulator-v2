/* Deform filter: stretches the face (big chin, puffed cheeks).
 * Ported from snapchat-clone/public/filters/src/deform.js (Jeeliz faceDeform demo). */
PoppFilters.register('deform', {
  label: 'Deform',
  create: function (three, ctx, spec) {
    var vertexShader = [
      'uniform mat2 videoTransformMat2;',
      'varying vec2 vUVvideo;',
      'const vec2 TEARPOINT0 = vec2(0.,-0.5);',
      'const vec2 DISPLACEMENT0 = vec2(0.,0.15);',
      'const float RADIUS0 = 0.4;',
      'const vec2 TEARPOINT1 = vec2(0.25,-0.4);',
      'const vec2 DISPLACEMENT1 = vec2(0.12,-0.07);',
      'const float RADIUS1 = 0.3;',
      'const vec2 TEARPOINT2 = vec2(-0.25,-0.4);',
      'const vec2 DISPLACEMENT2 = vec2(-0.12,-0.07);',
      'const float RADIUS2 = 0.3;',
      'void main() {',
      '  vec3 positionDeformed = position;',
      '  positionDeformed.xy += (1.-smoothstep(0.0, RADIUS0, distance(TEARPOINT0, position.xy)))*DISPLACEMENT0;',
      '  positionDeformed.xy += (1.-smoothstep(0.0, RADIUS1, distance(TEARPOINT1, position.xy)))*DISPLACEMENT1;',
      '  positionDeformed.xy += (1.-smoothstep(0.0, RADIUS2, distance(TEARPOINT2, position.xy)))*DISPLACEMENT2;',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(positionDeformed, 1.0);',
      '  vec4 projectedPosition0 = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '  vUVvideo = vec2(0.5,0.5) + videoTransformMat2*projectedPosition0.xy/projectedPosition0.w;',
      '}'
    ].join('\n');
    var fragmentShader = [
      'precision mediump float;',
      'uniform sampler2D samplerVideo;',
      'varying vec2 vUVvideo;',
      'void main() {',
      '  gl_FragColor = texture2D(samplerVideo, vUVvideo);',
      '}'
    ].join('\n');

    new THREE.BufferGeometryLoader().load(ctx.asset('models/faceLowPoly.json'), function (geometry) {
      geometry.computeVertexNormals();
      var mask = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader: vertexShader,
        fragmentShader: fragmentShader,
        uniforms: {
          samplerVideo: { value: JeelizThreeHelper.get_threeVideoTexture() },
          videoTransformMat2: { value: spec.videoTransformMat2 }
        }
      }));
      mask.frustumCulled = false;
      mask.scale.multiplyScalar(1.2);
      mask.position.set(0, 0.2, -0.5);
      three.faceObject.add(mask);
    });
    return {};
  }
});
