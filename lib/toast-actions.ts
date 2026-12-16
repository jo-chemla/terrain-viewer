// The buttons of the app's warnings: a notice that names a fix offers it.
import { getDefaultStore, type PrimitiveAtom, type WritableAtom } from "jotai"
import { pushToast } from "@/components/ui/toast"
import { settingsDialogOpenAtom } from "./settings-atoms"

/** Opens Settings with one of its sections unfolded. */
export function openSettingsAt(section?: PrimitiveAtom<boolean> | WritableAtom<boolean, [boolean], unknown>): void {
  const store = getDefaultStore()
  if (section) store.set(section as WritableAtom<boolean, [boolean], unknown>, true)
  store.set(settingsDialogOpenAtom, true)
}

/** A refused clipboard write: mostly a page without the focus, which the
 *  click on the button gives back. A link or a short text is shown, to be
 *  copied by hand. */
export function copyFailedToast(text: string): void {
  pushToast({
    key: "clipboard", tone: "alert", title: "Could not copy to the clipboard",
    body: text.length <= 300 ? text : "The browser refused the write, mostly because the page was not focused.",
    duration: 20000,
    action: {
      label: "Try again",
      onClick: () => {
        navigator.clipboard.writeText(text).then(
          () => pushToast({ key: "clipboard", title: "Copied", duration: 2500 }),
          () => pushToast({ key: "clipboard", tone: "alert", title: "Still refused", body: "The browser blocks the clipboard for this page. Select the text and copy it by hand.", duration: 10000 }),
        )
      },
    },
  })
}
