import WaveRecorder from '@/components/WaveRecorder';

export default function Page() {
  return (
    <main className="container">
      <h1>Surfer Big Wave Video</h1>
      <p className="tagline">Rendering a short video of a surfer riding a massive wave.</p>
      <WaveRecorder />
      <footer>
        <p>Tip: If recording fails, try switching browsers. Chrome usually works best.</p>
      </footer>
    </main>
  );
}
