/** What the setup guide needs from the platform. The phone app has its own copy of this file (it asks Android for the audio files). */
export const requestAudioAccess = async (): Promise<boolean> => true;
