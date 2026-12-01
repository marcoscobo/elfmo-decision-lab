import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ELFMo Decision Lab",
  description: "Compare adaptive RAG with a Jev-style decision model against large RAG. Real documents, context usage and transparent costs.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en-GB"><body>{children}</body></html>;
}
