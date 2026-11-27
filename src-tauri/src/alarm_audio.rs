//! The user-selected rounded B notification, repeated three times with 200 ms gaps.
//! Static storage keeps the WAV valid for the complete asynchronous Windows playback.

const SOUND: &[u8] = include_bytes!("../assets/rounded-b-repeat-three.wav");

#[cfg(windows)]
pub(crate) fn play() -> bool {
    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(sound: *const u16, module: *mut std::ffi::c_void, flags: u32) -> i32;
    }
    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_MEMORY: u32 = 0x0004;
    // SND_MEMORY interprets the pointer as a RIFF byte buffer, not a UTF-16 filename.
    // SOUND lives for the entire process, including after this asynchronous call returns.
    unsafe {
        PlaySoundW(
            SOUND.as_ptr().cast(),
            std::ptr::null_mut(),
            SND_ASYNC | SND_NODEFAULT | SND_MEMORY,
        ) != 0
    }
}

#[cfg(not(windows))]
pub(crate) fn play() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::SOUND;

    #[test]
    fn selected_audio_contains_three_identical_b_sequences_with_short_silent_gaps() {
        assert_eq!(&SOUND[0..4], b"RIFF");
        assert_eq!(&SOUND[8..12], b"WAVE");
        assert_eq!(&SOUND[36..40], b"data");
        assert_eq!(u16::from_le_bytes(SOUND[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(SOUND[22..24].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(SOUND[34..36].try_into().unwrap()), 16);
        let rate = u32::from_le_bytes(SOUND[24..28].try_into().unwrap()) as usize;
        assert_eq!(rate, 32_000);
        let content = &SOUND[44..];
        let sequence = rate * 2 * 5 / 4; // The original 1.25-second B, unchanged.
        let gap = rate * 2 / 5; // 0.2 seconds of silence.
        assert_eq!(content.len(), sequence * 3 + gap * 2);
        assert_eq!(
            &content[..sequence],
            &content[sequence + gap..sequence * 2 + gap]
        );
        assert_eq!(&content[..sequence], &content[(sequence + gap) * 2..]);
        assert!(content[sequence..sequence + gap]
            .iter()
            .all(|byte| *byte == 0));
        assert!(content[sequence * 2 + gap..(sequence + gap) * 2]
            .iter()
            .all(|byte| *byte == 0));
    }
}
