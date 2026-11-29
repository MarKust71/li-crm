"use client";

import { PendingCancel, PendingWatch, usePendingDialog } from "@/components/pending-dialog";
import { SubmitButton } from "@/components/submit-button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { mergeCandidateAction } from "./actions";

type Props = { candidateId: string; contactId: string; name: string; oldUrl: string; newUrl: string; archived: boolean; back: string };

/** Potwierdzenie „To ta sama osoba” ze starym i nowym adresem profilu. */
export function MergeDialog({ candidateId, contactId, name, oldUrl, newUrl, archived, back }: Props) {
  const pendingDialog = usePendingDialog();
  return (
    <AlertDialog {...pendingDialog.dialog}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="xs">
          To ta sama osoba
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent {...pendingDialog.content}>
        <AlertDialogHeader>
          <AlertDialogTitle>Zmienić adres profilu kontaktu {name}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2 text-left">
              <p className="break-all">
                Obecny: {oldUrl}
                <br />
                Nowy: {newUrl}
              </p>
              <p>Historia i etap zostają, a obecny adres zostanie zapamiętany jako poprzedni. Wyświetlenia profilu z poczekalni przejdą na kontakt, a wpis z poczekalni zniknie.</p>
              {archived && <p>Kontakt jest zarchiwizowany i taki zostanie.</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <form action={mergeCandidateAction} className="contents">
            <input type="hidden" name="candidateId" value={candidateId} />
            <input type="hidden" name="contactId" value={contactId} />
            <input type="hidden" name="back" value={back} />
            <PendingWatch {...pendingDialog.watch} />
            <PendingCancel>Anuluj</PendingCancel>
            <SubmitButton pendingLabel="Zapisuję…">Zmień adres</SubmitButton>
          </form>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
