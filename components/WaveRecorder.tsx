"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

const DURATION_SECONDS = 8; // target recording duration
const FPS = 30; // capture frames per second

function getWaveHeight(x: number, z: number, t: number) {
  // Composite sine waves for a big swell look
  const a1 = 1.6, k1 = 0.18, s1 = 1.0; // amplitude, wavenumber, speed
  const a2 = 0.5, k2 = 0.5, s2 = 1.6;
  const a3 = 0.25, k3 = 1.2, s3 = 2.2;
  return (
    a1 * Math.sin(k1 * (x + s1 * t)) +
    a2 * Math.sin(k2 * (x * 0.4 + z * 0.3 + s2 * t * 0.8)) +
    a3 * Math.sin(k3 * (z + s3 * t * 0.6))
  );
}

function getWaveNormal(x: number, z: number, t: number): THREE.Vector3 {
  const eps = 0.01;
  const h = getWaveHeight(x, z, t);
  const hx = (getWaveHeight(x + eps, z, t) - h) / eps;
  const hz = (getWaveHeight(x, z + eps, t) - h) / eps;
  const n = new THREE.Vector3(-hx, 1, -hz);
  n.normalize();
  return n;
}

export default function WaveRecorder() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const [recording, setRecording] = useState(false);
  const [done, setDone] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("Initializing...");

  const { width, height } = useMemo(() => ({ width: 960, height: 540 }), []);

  useEffect(() => {
    if (!mountRef.current) return;

    const container = mountRef.current;

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0a1420, 20, 160);

    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000);
    camera.position.set(-12, 6, 10);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x06111c);

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = 'auto';

    const hemi = new THREE.HemisphereLight(0x87cefa, 0x0a1020, 0.6);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(10, 12, 5);
    scene.add(dir);

    // Water plane with vertex displacement in JS (CPU), simpler and robust for recording
    const planeGeo = new THREE.PlaneGeometry(200, 80, 200, 80);
    planeGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b3954,
      metalness: 0.1,
      roughness: 0.35,
      transmission: 0.1,
      clearcoat: 0.8,
      clearcoatRoughness: 0.3,
      envMapIntensity: 0.6,
      side: THREE.DoubleSide,
    });
    const water = new THREE.Mesh(planeGeo, waterMat);
    scene.add(water);

    // Sky gradient backdrop
    const skyGeo = new THREE.SphereGeometry(400, 32, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        top: { value: new THREE.Color(0x0b1c2a) },
        bottom: { value: new THREE.Color(0x0a2742) },
      },
      vertexShader: `varying vec3 vWorldPosition; void main(){ vec4 p = modelMatrix * vec4(position,1.0); vWorldPosition = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`,
      fragmentShader: `varying vec3 vWorldPosition; uniform vec3 top; uniform vec3 bottom; void main(){ float h = normalize(vWorldPosition).y * 0.5 + 0.5; gl_FragColor = vec4(mix(bottom, top, smoothstep(0.0, 1.0, h)), 1.0); }`,
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    scene.add(sky);

    // Simple surfer: board + body
    const surfer = new THREE.Group();
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.1, 0.6).toNonIndexed(),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5, metalness: 0.0 })
    );
    board.castShadow = false;
    board.receiveShadow = false;
    surfer.add(board);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.9, 16), new THREE.MeshStandardMaterial({ color: 0x60a5fa }));
    torso.position.y = 0.65;
    surfer.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 20), new THREE.MeshStandardMaterial({ color: 0xfcd34d }));
    head.position.y = 1.25;
    surfer.add(head);
    scene.add(surfer);

    // Crest spray hints (particles)
    const sprayGeo = new THREE.BufferGeometry();
    const sprayCount = 600;
    const sprayPos = new Float32Array(sprayCount * 3);
    sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
    const sprayMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.05, transparent: true, opacity: 0.7 });
    const spray = new THREE.Points(sprayGeo, sprayMat);
    scene.add(spray);

    // Animation state
    let t = 0;
    const clock = new THREE.Clock();

    const updateWater = (time: number) => {
      const pos = planeGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const y = getWaveHeight(x, z, time);
        pos.setY(i, y);
      }
      pos.needsUpdate = true;
      planeGeo.computeVertexNormals();
    };

    const updateSurfer = (time: number) => {
      const pathX = -60 + (time * 8); // move forward along +X
      const z = 0;
      const y = getWaveHeight(pathX, z, time) + 0.45;
      surfer.position.set(pathX, y, z);
      const n = getWaveNormal(pathX, z, time);
      // Align board with local slope (tilt into wave)
      const forward = new THREE.Vector3(1, 0, 0);
      const right = new THREE.Vector3().crossVectors(n, forward).normalize();
      const adjustedForward = new THREE.Vector3().crossVectors(right, n).normalize();
      const m = new THREE.Matrix4().makeBasis(right, n, adjustedForward);
      surfer.setRotationFromMatrix(m);
      surfer.rotateY(Math.PI / 2);
    };

    const updateSpray = (time: number) => {
      const crestX = -60 + (time * 8) + 2.2;
      for (let i = 0; i < sprayCount; i++) {
        const localX = crestX + (Math.random() * 2 - 1) * 0.6;
        const localZ = (Math.random() * 2 - 1) * 0.8;
        const baseY = getWaveHeight(localX, localZ, time);
        const upward = Math.random() * 0.6;
        sprayPos[i * 3 + 0] = localX;
        sprayPos[i * 3 + 1] = baseY + 1.2 + upward;
        sprayPos[i * 3 + 2] = localZ;
      }
      (spray.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      spray.material.opacity = 0.6 + 0.3 * Math.sin(time * 5.0);
    };

    // Camera follows surfer
    const updateCamera = () => {
      const target = surfer.position.clone();
      const behind = new THREE.Vector3(-6, 3, 5);
      const camPos = target.clone().add(behind);
      camera.position.lerp(camPos, 0.08);
      camera.lookAt(target.x + 2.5, target.y + 0.3, target.z);
    };

    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'canvasWrap card';
    wrap.appendChild(canvas);
    const watermark = document.createElement('div');
    watermark.className = 'watermark';
    watermark.textContent = 'Surfer Big Wave ? Rendered';
    wrap.appendChild(watermark);
    container.appendChild(wrap);

    // MediaRecorder setup
    let stream: MediaStream | null = null;
    let frameInterval: number | null = null;
    let targetFrames = DURATION_SECONDS * FPS;
    let framesCaptured = 0;

    const tryGetRecorder = (): MediaRecorder | null => {
      if (!('MediaRecorder' in window)) return null;
      try {
        const s = canvas.captureStream(FPS);
        stream = s;
        const mimeTypes = [
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm',
        ];
        let chosen: string | undefined;
        for (const mt of mimeTypes) {
          if ((window as any).MediaRecorder.isTypeSupported(mt)) { chosen = mt; break; }
        }
        const rec = new MediaRecorder(s, chosen ? { mimeType: chosen, videoBitsPerSecond: 6000000 } : undefined);
        return rec;
      } catch {
        return null;
      }
    };

    const startRecording = () => {
      const rec = tryGetRecorder();
      if (!rec) {
        setStatus('Recording not supported on this browser. Try Chrome desktop.');
        return;
      }
      mediaRecorderRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        setDownloadUrl(url);
        setDone(true);
        setRecording(false);
        setStatus('Recording complete. Preview and download below.');
        if (videoRef.current) {
          videoRef.current.src = url;
          videoRef.current.play().catch(() => {});
        }
      };
      rec.start();
      setRecording(true);
      setStatus('Recording...');
    };

    // Animation/render loop
    const renderFrame = () => {
      const dt = clock.getDelta();
      t += dt;
      updateWater(t);
      updateSurfer(t);
      updateSpray(t);
      updateCamera();
      renderer.render(scene, camera);
    };

    let rafId = 0;
    const animate = () => {
      renderFrame();
      rafId = requestAnimationFrame(animate);
    };

    // Start animation and controlled frame stepping for stable capture
    animate();
    startRecording();

    // Also step frames at target FPS to bound recording length
    frameInterval = window.setInterval(() => {
      framesCaptured++;
      if (framesCaptured >= targetFrames) {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
        if (frameInterval) { clearInterval(frameInterval); frameInterval = null; }
      }
    }, 1000 / FPS);

    setStatus('Rendering and recording...');

    const onResize = () => {
      const scale = Math.min(1, container.clientWidth / width);
      renderer.setSize(width * scale, height * scale, false);
      camera.aspect = (width * scale) / (height * scale);
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize);
    onResize();

    return () => {
      cancelAnimationFrame(rafId);
      if (frameInterval) clearInterval(frameInterval);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      stream?.getTracks().forEach((tr) => tr.stop());
      renderer.dispose();
      planeGeo.dispose();
      waterMat.dispose();
      skyGeo.dispose();
      (skyMat as any).dispose?.();
      container.innerHTML = '';
      window.removeEventListener('resize', onResize);
    };
  }, [height, width]);

  return (
    <section className="card">
      <div ref={mountRef} />
      <div className="controls">
        <button className="secondary" disabled={recording || done} onClick={() => window.location.reload()}>Render again</button>
        {downloadUrl && (
          <a href={downloadUrl} download={`surfer-big-wave-${Date.now()}.webm`}>
            <button>Download video</button>
          </a>
        )}
      </div>
      <div className="status">{status}</div>
      <div className="preview">
        <video ref={videoRef} className="video" controls playsInline />
      </div>
    </section>
  );
}
