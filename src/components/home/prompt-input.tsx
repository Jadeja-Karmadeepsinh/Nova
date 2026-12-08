"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, AtSign, ChevronDown, RefreshCw } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useCreateProject } from "@/features/projects/hooks/projects";

import {
  getRandomPromptTemplate,
  promptTemplateCategories,
} from "@/components/home/prompt-templates";

const chipClassName =
  "inline-flex items-center rounded-full bg-black/[0.04] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.04),inset_0_1px_0_0_rgba(255,255,255,0.6)] transition-colors hover:bg-black/[0.07] dark:bg-white/[0.04] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.02),inset_0_1px_0_0_rgba(255,255,255,0.04)] dark:hover:bg-white/[0.08]";

/**
 * Main prompt composer on the home page.
 *
 * Lets the user type (or pick a template/random idea for) a build prompt and
 * submit it. On submit it creates a new project and navigates to its workspace,
 * surfacing failures as toasts. Pressing Enter (without Shift) submits.
 */
export function PromptInput() {
  const [prompt, setPrompt] = useState("");
  const router = useRouter();
  const {
    mutate: createProject,
    isPending,
  } = useCreateProject();
  const { resolvedTheme } = useTheme();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const beamTheme = mounted && resolvedTheme === "light" ? "light" : "dark";

  function handleSubmit() {
    createProject(prompt, {
      onSuccess: (project) => {
        router.push(`/projects/${project.id}`);
      },
      onError: (error) => {
        toast.error(error.message);
      }
    });
  }

  /**
   * Replace the textarea contents with a chosen template prompt.
   *
   * @param nextPrompt - The template prompt text to load into the input.
   */
  function applySuggestion(nextPrompt: string) {
    setPrompt(nextPrompt);
  }

  /**
   * Load a random template prompt into the input ("Random idea").
   */
  function shuffleSuggestions() {
    setPrompt(getRandomPromptTemplate().prompt);
  }

  return (
    <div className="flex w-full flex-col gap-6">
      <BorderBeam size="md" colorVariant="colorful" theme={beamTheme} className="w-full">
        <div className="relative flex w-full flex-col overflow-hidden rounded-[20px] bg-card/90 p-2.5 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08),0_2px_16px_rgba(0,0,0,0.04)] dark:bg-[#1d1d1d] dark:shadow-[inset_0_0_0_1px_rgba(44,47,54,0.52),inset_0_0_50px_0_rgba(255,255,255,0.02)]">
          <div className="flex items-center px-0.5">
            <button
              type="button"
              aria-label="Mention context"
              className={cn(chipClassName, "h-6 px-1.5 text-muted-foreground dark:text-[#808388]")}
            >
              <AtSign className="size-3.5" />
            </button>
          </div>

          <Textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Build anything..."
            rows={3}
            // disabled={isPending}
            className="min-h-20 w-full resize-none rounded-none border-0 bg-transparent px-1.5 pt-3 pb-2 text-sm leading-relaxed text-foreground shadow-none ring-0 placeholder:text-muted-foreground/70 focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent dark:placeholder:text-[#4e4e4e]"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                handleSubmit();
              }
            }}
          />

          <div className="mt-1 flex items-center gap-2 px-0.5">
            <button
              type="button"
              className={cn(
                chipClassName,
                "h-6 gap-1 pr-1.5 pl-2 text-xs leading-none text-foreground/80 dark:text-[#caccd2]",
              )}
            >
              Agent
              <ChevronDown className="size-3.5 text-muted-foreground opacity-60 dark:text-[#8b9099]" />
            </button>

            <button
              type="button"
              className={cn(
                chipClassName,
                "h-6 gap-1 pr-1.5 pl-2 text-xs leading-none text-foreground/80 dark:text-[#caccd2]",
              )}
            >
              Auto
              <ChevronDown className="size-3.5 text-muted-foreground opacity-60 dark:text-[#8b9099]" />
            </button>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={!prompt.trim() || isPending}
              aria-label="Submit prompt"
              className={cn(
                "ml-auto flex size-7 items-center justify-center rounded-full transition-all",
                !prompt.trim() || isPending
                  ? cn(
                      chipClassName,
                      "cursor-not-allowed text-muted-foreground/70 opacity-70 dark:text-[#8b8b8b]",
                    )
                  : "bg-primary text-primary-foreground shadow-sm hover:bg-primary/90",
              )}
            >
              {isPending ? <Spinner className="size-3.5" /> : <ArrowUp className="size-4" />}
            </button>
          </div>
        </div>
      </BorderBeam>

      <div className="flex w-full flex-col gap-5 text-left">
        {promptTemplateCategories.map((category) => (
          <div key={category.name} className="flex flex-col gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {category.name}
            </p>
            <div className="flex flex-wrap gap-2">
              {category.templates.map(({ label, icon: Icon, prompt: templatePrompt }) => (
                <Button
                  key={label}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={isPending}
                  onClick={() => applySuggestion(templatePrompt)}
                >
                  <Icon />
                  {label}
                </Button>
              ))}
            </div>
          </div>
        ))}

        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-full text-muted-foreground"
            disabled={isPending}
            onClick={shuffleSuggestions}
          >
            <RefreshCw />
            Random idea
          </Button>
        </div>
      </div>
    </div>
  );
}
