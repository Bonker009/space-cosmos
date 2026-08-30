import GraphView from "@/components/graph-view";

export default function Home() {
  return (
    <main className="relative flex-1">
      {/* Each of these is independent — drop any one to switch that element off. */}
      <GraphView
        wind
        milkyWay
        meteors
        comet
        spaceship
        eyes
        bloom
        className="absolute inset-0 h-full w-full"
      />
    </main>
  );
}
