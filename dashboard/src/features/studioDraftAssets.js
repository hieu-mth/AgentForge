// Pin bytes (and the receipt when present), not the draft ID's latest revision.
export function draftAssetUrls(job){
  const base='/api/film/drafts/'+job.id+'/';
  const receipt=job.receipt_sha;
  const suffix=receipt?'-'+receipt:'';
  const subtitles=receipt&&job.subtitle_sha?job.subtitle_sha+suffix:null;
  return {
    video:base+'preview-'+job.video_sha+suffix,
    receipt:receipt?base+'receipt-'+receipt:undefined,
    captions:subtitles?base+'captions-'+subtitles:undefined,
    captionPreview:subtitles?base+'caption-preview-'+subtitles:undefined,
  };
}

export function draftAssetRevision(job){
  return [job.video_sha,job.receipt_sha,job.subtitle_sha].join(':');
}
