"use client";
import dynamic from "next/dynamic";

const TheStreet = dynamic(() => import("@/components/TheStreet"), { ssr: false });

export default function StreetPage() {
  return <TheStreet />;
}
