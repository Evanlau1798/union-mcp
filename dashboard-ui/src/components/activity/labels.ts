import { languageState } from '@/i18n';

const copy={
  '拖曳或滾輪平移，Alt＋滾輪縮放':['Drag or scroll to pan, Alt + scroll to zoom','拖动或滚轮平移，Alt＋滚轮缩放','ドラッグまたはホイールで移動、Alt＋ホイールで拡大・縮小'],
  '單指平移，雙指縮放':['Swipe to pan, pinch to zoom','单指平移，双指缩放','スワイプで移動、ピンチで拡大・縮小'],
  '左右鍵平移，＋／－縮放':['Arrow keys to pan, + / − to zoom','左右键平移，＋／－缩放','左右キーで移動、＋／－で拡大・縮小'],
  '搜尋或篩選條件仍生效。':['Your search or filters are still applied.','仍在使用当前搜索或筛选条件。','検索条件または絞り込みが有効です。'],
  '活動':['Activity','活动','アクティビティ'],
  '查全部紀錄':['Search all history','查全部记录','全履歴を検索'],
  '查全部':['Search all','查全部','全件検索'],
  '全部紀錄':['All history','全部记录','全履歴'],
  '回到即時':['Back to live','回到实时','ライブに戻る'],
  '即時區間':['Live range','实时区间','ライブ範囲'],
  '近 1 分鐘':['Last minute','近 1 分钟','直近 1 分'],
  '自訂區間':['Custom range','自定义时段','期間を指定'],
  '今天':['Today','今天','今日'],
  '昨天':['Yesterday','昨天','昨日'],
  '近 7 天':['7 days','近 7 天','過去7日'],
  '近 30 天':['30 days','近 30 天','過去30日'],
  '到今天':['To today','到今天','今日まで'],
  '開始':['From','开始','開始'],
  '結束（不含）':['Until (exclusive)','结束（不含）','終了（含まず）'],
  '請確認起訖時間，結束須晚於開始。':['Check both times. The end must be after the start.','请检查起止时间，结束须晚于开始。','開始・終了日時を確認してください。終了は開始より後の日時にしてください。'],
  '套用區間':['Apply range','应用时段','適用'],
  '上層區間':['Previous range','上一级时段','元の期間'],
  '此段開始':['Started','本段开始','開始'],
  '跨段':['Carried over','跨段','継続'],
  '選取':['Selected','已选','選択中'],
  '清除選取':['Clear selection','清除选择','選択解除'],
  '清除條件':['Clear filters','清除条件','条件を解除'],
  '搜尋活動':['Search activity','搜索活动','アクティビティを検索'],
  '常用搜尋':['Quick searches','常用搜索','よく使う検索'],
  '篩選條件':['Filters','筛选条件','絞り込み'],
  '指令':['Commands','命令','コマンド'],
  '目前沒有符合的指令':['No matching commands','当前没有匹配的命令','一致するコマンドはありません'],
  '最近使用的指令':['Recent commands','最近使用的命令','最近使ったコマンド'],
  '按 Tab 補全':['Tab to complete','按 Tab 补全','Tab で補完'],
  '移除條件':['Remove filter','移除条件','条件を解除'],
  '近 5 分鐘的異常':['Errors in the last 5 minutes','近 5 分钟的异常','過去5分間のエラー'],
  '近 1 小時的慢請求':['Slow requests in the last hour','近 1 小时的慢请求','過去1時間の遅いリクエスト'],
  '近 24 小時的圖片':['Images in the last 24 hours','近 24 小时的图片','過去24時間の画像'],
  '搜尋工具、指令或錯誤代碼':['Tool, command or error code','搜索工具、命令或错误代码','ツール、コマンド、エラーコード'],
  '搜尋已去敏的摘要與預覽，不含完整輸出。':['Searches redacted summaries and previews only.','仅搜索脱敏后的摘要和预览。','マスク済みの要約とプレビューを検索します。'],
  '已保留的紀錄':['Retained history','保留的记录','保存済みの履歴'],
  '暫停畫面更新，服務仍會繼續。':['Pause display updates. Services keep running.','暂停画面更新，服务继续运行。','表示の更新だけを一時停止します。'],
  '無法載入活動':['Could not load activity','无法加载活动','アクティビティを読み込めませんでした'],
  '查詢逾時，請縮小範圍再試。':['Timed out. Narrow the range and retry.','查询超时，请缩小范围后重试。','時間切れです。範囲を絞って再試行してください。'],
  '正在重新連線':['Reconnecting','正在重新连接','再接続中'],
  '查詢忙碌，請稍後重試。':['Query busy. Try again shortly.','查询繁忙，请稍后重试。','処理中です。しばらくしてから再試行してください。'],
  '目前顯示上次結果':['Showing previous results','显示上次结果','前回の結果を表示中'],
  '紀錄已有變動，請重新整理。':['History changed. Refresh to continue.','记录已变更，请刷新。','履歴が変わりました。更新してください。'],
  '目前沒有保留的紀錄':['No retained records','当前没有保留的记录','保存された履歴はありません'],
  '這段時間早於最早保留的紀錄。':['This range predates retained activity.','此时段早于最早保留的记录。','この期間は保存された履歴より前です。'],
  '已暫停收集活動':['Activity recording is paused','已暂停记录活动','記録を停止中'],
  '新增':['New','新增','新着'],
  '時間軸':['Timeline','时间轴','タイムライン'],
  '分段統計':['Activity by interval','分段统计','区間別の集計'],
  '紀錄時間':['Record time','记录时间','記録時刻'],
  '已隱藏輪詢':['Hidden polls','已隐藏轮询','非表示の定期照会'],
  '展開圖表':['Show chart','展开图表','グラフを表示'],
  '收起圖表':['Hide chart','收起图表','グラフを閉じる'],
};
export function a(key:keyof typeof copy){
  const locale=languageState().resolved;
  return locale==='zh-TW'?key:copy[key][locale==='en'?0:locale==='ja'?2:1];
}

const stamps=new Map<string,Intl.DateTimeFormat>();
export function stamp(ms:number,day=true){
  const locale=languageState().resolved;
  const key=locale+day;
  let fmt=stamps.get(key);
  if(!fmt){
    fmt=new Intl.DateTimeFormat(locale,{
      ...(day?{year:'numeric',month:'short',day:'numeric',timeZoneName:'shortOffset'}:{}),
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
    });
    stamps.set(key,fmt);
  }
  return fmt.format(ms);
}
