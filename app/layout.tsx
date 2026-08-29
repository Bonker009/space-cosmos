import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Graph view",
  description:
    "A force-directed knowledge graph floating in space: orbit it, drag a node, hover to isolate its neighbours.",
};

export const viewport: Viewport = {
  themeColor: "#070b1c",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
