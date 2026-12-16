// 站点配置：送给谁、要不要留名，都只改这里
export const SITE = {
  // 你的名字。填了之后，「发给他」会变成「发给某某」
  ownerName: '',
  // 收到分享链接时，欢迎语里怎么称呼你
  ownerLabel: ''
};

export function shareButtonLabel() {
  return SITE.ownerName ? `发给${SITE.ownerName}` : '发给他';
}