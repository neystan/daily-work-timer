import { mount } from 'svelte';
import TimerPreview from './TimerPreview.svelte';
import { initializeAppearance } from './lib/appearance';
import './styles.css';

initializeAppearance();
mount(TimerPreview, { target: document.getElementById('app')! });
