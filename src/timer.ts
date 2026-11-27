import { mount } from 'svelte';
import TimerPreview from './TimerPreview.svelte';
import './styles.css';

mount(TimerPreview, { target: document.getElementById('app')! });
