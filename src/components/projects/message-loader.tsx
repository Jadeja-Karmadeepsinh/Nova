"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

//TODO: learn about this
const loadingMessages = [
  "Thinking...",
  "Loading...",
  "Generating...",
  "Processing...",
  "Analyzing your prompt...",
  "Generating response...",
  "Adding final touches...",
  "Almost there...",
];

/**
 * Cycles through playful status phrases with a shimmer animation.
 *
 * Advances to the next message every 2 seconds, looping back to the start.
 */
function ShimmerMessages() {
  const [currentMessageIndex, setCurrentMessageIndex] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentMessageIndex((prevIndex) => (prevIndex + 1) % loadingMessages.length);
    }, 2000);

    return () => clearInterval(interval);
  }, []);

  return (
    <span className="animate-pulse text-base text-muted-foreground">
      {loadingMessages[currentMessageIndex]}
    </span>
  );
}

/**
 * Placeholder assistant message shown while a response is being generated.
 *
 * Mirrors the assistant message layout (nova0 mark + content) but renders
 * rotating {@link ShimmerMessages} instead of real content.
 */
export default function MessageLoading() {
  return (
    <div className="group flex flex-col px-2 pb-4">
      <div className="mb-2 flex items-center gap-2 pl-2">
        <Image
          src="/nova0-mark.svg"
          alt="Nova0"
          width={44}
          height={28}
          loading="eager"
          className="h-7 w-auto shrink-0 dark:invert"
        />
      </div>
      <div className="flex flex-col gap-y-4 pl-8.5">
        <ShimmerMessages />
      </div>
    </div>
  );
}
