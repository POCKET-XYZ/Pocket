import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

/** The contract's page with its edit dialog already open. */
export function editContractPath(contractId: string): string {
  return `/contracts/${contractId}?editar=1`;
}

/**
 * Whether the contract's edit dialog is open. It starts open when the page was
 * reached through `editContractPath`; closing it clears that from the address,
 * so a reload does not open it again.
 */
export function useEditLink(): [boolean, (open: boolean) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const linked = useSearchParams().get('editar') === '1';
  const [open, setOpen] = useState(linked);
  return [
    open,
    (next) => {
      setOpen(next);
      if (!next && linked) router.replace(pathname, { scroll: false });
    },
  ];
}
