import type { Page } from './flow';
import { label } from './words';

const steps = ['pickService','linkUp','connectTo','confirmTest'] as const;

export function currentStep(page:Page) {
  if (page === 'platform' || page === 'other') return 0;
  if (page === 'attach') return 2;
  if (page === 'check') return 3;
  return 1;
}

export function StepIndicator({page,done}:{page:Page;done:boolean}) {
  const now = currentStep(page);
  return <ol className="setup-steps" aria-label={label('stages')}>
    {steps.map((step,i)=>
      <li key={step} aria-current={i===now?'step':undefined} data-finished={done || i<now || undefined}>
        <span aria-hidden="true">{done || i<now ? '✓' : i+1}</span>
        {label(step)}
      </li>)}
  </ol>;
}
export function stepLabel(page:Page) {
  return label('testCount',String(currentStep(page)+1)).replace('{1}', String(steps.length));
}
