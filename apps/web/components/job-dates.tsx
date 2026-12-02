'use client';

import type { Application, Job, JobDatesInput, JobListing } from '@pocket/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '@/lib/api';
import { todayIso } from '@/lib/format';

/** Whether a date of the job already passed, so experts would read it as stale. */
export function hasPastDates(job: Pick<Job, 'deadline' | 'milestones'>): boolean {
  const today = todayIso();
  return (
    job.deadline.slice(0, 10) < today ||
    job.milestones.some((milestone) => milestone.dueDate.slice(0, 10) < today)
  );
}

/**
 * Whether the startup moved the job's dates after this application was sent,
 * while it still waits for an answer.
 */
export function datesMovedSince(
  application: Pick<Application, 'status' | 'createdAt'>,
  job: Pick<Job, 'datesChangedAt'>,
): boolean {
  return (
    application.status === 'submitted' &&
    !!job.datesChangedAt &&
    new Date(job.datesChangedAt).getTime() > new Date(application.createdAt).getTime()
  );
}

/**
 * The startup's button to move the dates of its posted job: the deadline and
 * each milestone's delivery, nothing else.
 */
export function ChangeDatesButton({ job }: { job: JobListing }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className="w-full" onClick={() => setOpen(true)}>
        <CalendarClock aria-hidden />
        Cambiar fechas
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          {/* Mounted on open, so it starts from the job's current dates. */}
          {open ? <DatesForm job={job} onDone={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function DatesForm({ job, onDone }: { job: JobListing; onDone: () => void }) {
  const today = todayIso();
  // A date that already passed starts empty: it has to be picked again.
  const current = (value: string) => {
    const calendarDay = value.slice(0, 10);
    return calendarDay < today ? '' : calendarDay;
  };
  const [deadline, setDeadline] = useState(() => current(job.deadline));
  const [dueDates, setDueDates] = useState<Record<string, string>>(() =>
    Object.fromEntries(job.milestones.map((each) => [each.id, current(each.dueDate)])),
  );
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (body: JobDatesInput) =>
      api<JobListing>(`/jobs/${job.id}/dates`, { method: 'PUT', body }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['jobs', job.id], updated);
      toast.success('Fechas actualizadas');
      onDone();
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const unchanged =
    deadline === job.deadline.slice(0, 10) &&
    job.milestones.every((each) => dueDates[each.id] === each.dueDate.slice(0, 10));

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate({
      deadline,
      milestones: job.milestones.map((each) => ({ id: each.id, dueDate: dueDates[each.id] })),
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Cambiar fechas</DialogTitle>
        <DialogDescription>
          Elige la nueva fecha límite y la entrega de cada hito. Lo demás del trabajo no
          cambia.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <Label htmlFor="dates-deadline" className="text-navy">
          Fecha límite<span className="text-destructive">*</span>
        </Label>
        <Input
          id="dates-deadline"
          type="date"
          required
          min={today}
          value={deadline}
          onChange={(event) => setDeadline(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Ningún hito puede entregarse después de esta fecha.
        </p>
      </div>

      {job.milestones.map((milestone, index) => (
        <div key={milestone.id} className="space-y-1.5">
          <Label htmlFor={`dates-${milestone.id}`} className="text-navy">
            Entrega del hito {index + 1}
            <span className="text-destructive">*</span>
          </Label>
          <p className="break-words text-sm text-muted-foreground">{milestone.title}</p>
          <Input
            id={`dates-${milestone.id}`}
            type="date"
            required
            min={today}
            max={deadline || undefined}
            value={dueDates[milestone.id] ?? ''}
            onChange={(event) =>
              setDueDates((before) => ({ ...before, [milestone.id]: event.target.value }))
            }
          />
        </div>
      ))}

      {job.applicationCount > 0 ? (
        <p className="rounded-xl bg-muted/50 p-3 text-sm text-muted-foreground">
          Quienes ya se postularon verán un aviso de que cambiaste las fechas.
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" disabled={save.isPending || unchanged}>
          {save.isPending ? 'Guardando...' : 'Guardar fechas'}
        </Button>
      </DialogFooter>
    </form>
  );
}
