/** Deletes all of a message's or inbox's objects, including across R2 list pages. */
export const deletePrefix = async (bucket: R2Bucket, prefix: string): Promise<void> => {
  let options: R2ListOptions = { prefix };
  for (;;) {
    const page = await bucket.list(options);
    if (page.objects.length > 0) await bucket.delete(page.objects.map(({ key }) => key));
    if (!page.truncated) return;
    options = { prefix, cursor: page.cursor };
  }
};
