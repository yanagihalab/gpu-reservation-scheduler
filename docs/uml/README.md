# UML図

[要求仕様書とUML図（Word）](../requirements-and-uml.docx) の図を掲載しています。
要求IDと受入条件は [要求仕様書](../requirements.md) を参照してください。

| 図ID | 図 | SVG | 編集用ソース |
| --- | --- | --- | --- |
| UML-01 | ユースケース図 | [表示](svg/01-use-cases.svg) | [PlantUML](01-use-cases.puml) |
| UML-02 | ワンタイムコード認証のシーケンス図 | [表示](svg/02-code-authentication.svg) | [PlantUML](02-code-authentication.puml) |
| UML-03 | 予約登録と競合のシーケンス図 | [表示](svg/03-booking-conflict.svg) | [PlantUML](03-booking-conflict.puml) |
| UML-04 | GPU計測と終了見込みのシーケンス図 | [表示](svg/04-telemetry-eta.svg) | [PlantUML](04-telemetry-eta.puml) |
| UML-05 | 論理クラス図 | [表示](svg/05-domain-class.svg) | [PlantUML](05-domain-class.puml) |
| UML-06 | 予約状態図 | [表示](svg/06-booking-state.svg) | [PlantUML](06-booking-state.puml) |
| UML-07 | プライベートネットワークの参照配置図 | [表示](svg/07-vpn-deployment.svg) | [PlantUML](07-vpn-deployment.puml) |

## 図を再生成する

PlantUML 1.2025.10で描画を確認しました。JavaとPlantUMLを用意し、リポジトリのルートで実行します。
共通スタイルは [_theme.puml](_theme.puml) にあります。表示環境に合わせて日本語フォントを指定できます。

```sh
java -jar plantuml.jar -charset UTF-8 -tsvg -o svg docs/uml/0*.puml
```
