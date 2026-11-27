// Repeat the same full request only for transient 503 responses.
export async function retryGemini503<T extends {status: number}>(
  request: (attempt: number) => Promise<T>,
  wait: (milliseconds: number) => Promise<void>,
) {
  let response = await request(0);
  const delays = [2000, 5000, 10000];
  for (let index = 0; index < delays.length && response.status === 503; index++) {
    await wait(delays[index]);
    response = await request(index + 1);
  }
  return response;
}
