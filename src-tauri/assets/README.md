# 到点提示音

`rounded-b-repeat-three.wav`为用户已试听确认的B圆润音效完整重复三遍，每遍间隔0.2秒，总长4.15秒。PCM 16-bit、单声道、32 kHz，265644字节。

声音由本项目代码合成，不是Windows系统音或第三方音效素材。与讨论时确认的`artifacts/sound-previews/b-repeat-three/b-original-repeated-three-times.wav`逐字节一致；SHA256：`21E41145905F37FA89FC9F1FEF6596C051C3F6D42ED7FE4074099CE9BD9F939E`。

`alarm_audio.rs`将该文件静态嵌入程序，通过Windows异步播放；三遍已在文件中排好，不需要循环线程或常驻播放器。已有声音开关及每周期一次的提醒去重继续生效。
