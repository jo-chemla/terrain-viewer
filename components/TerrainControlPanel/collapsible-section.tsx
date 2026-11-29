import type React from "react"
import { useAtom, type PrimitiveAtom } from "jotai"
import { ChevronDown } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

// A block of a dialog that folds on its own, its open state persisted in an
// atomWithStorage field (lib/settings-atoms.ts, booleanField) so it survives a
// dialog close/reopen and a page reload. Used by the Settings dialog's
// sections and the Share dialog's blocks. `card` draws the block in a
// bordered box (the Share dialog's folds all use it, so they match).
export const CollapsibleSection: React.FC<{
  title: React.ReactNode
  openAtom: PrimitiveAtom<boolean>
  /** Before the title, after the chevron (an icon). */
  icon?: React.ReactNode
  /** Right of the title, outside the trigger (buttons, a badge). */
  headerExtra?: React.ReactNode
  titleClassName?: string
  contentClassName?: string
  /** A bordered card around the block (header and content). */
  card?: boolean
  children: React.ReactNode
}> = ({ title, openAtom, icon, headerExtra, titleClassName = "text-sm font-semibold", contentClassName = "space-y-3 pt-2", card = false, children }) => {
  const [isOpen, setIsOpen] = useAtom(openAtom)
  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} className={card ? "rounded-md border border-border bg-muted/20 px-3 py-2 min-w-0" : "min-w-0"}>
      <div className="flex items-center justify-between gap-2 min-w-0">
        <CollapsibleTrigger className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer">
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
          {icon}
          <h3 className={`min-w-0 break-words ${titleClassName}`}>{title}</h3>
        </CollapsibleTrigger>
        {headerExtra}
      </div>
      <CollapsibleContent className={contentClassName}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}
