import { HelpIndex } from "@/components/help/HelpIndex";

// 11.G4: in-app help. Articles are static; the search runs in the browser.
export default function HelpPage() {
  return (
    <main>
      <h1>Help</h1>
      <HelpIndex />
    </main>
  );
}
