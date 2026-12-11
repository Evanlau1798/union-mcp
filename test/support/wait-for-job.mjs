export async function waitForJob(host, receipt, timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  while (receipt.status === 'queued' || receipt.status === 'running') {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error(`Job ${receipt.job_id} did not settle within ${timeoutMs}ms`);
    receipt = await host.call('job', {
      action: 'status', job_id: receipt.job_id, wait_ms: Math.min(1000, remaining),
    });
  }
  return receipt;
}
