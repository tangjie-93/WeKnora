/** 公共单项说明折叠面板的展示配置，不承载业务或展开持久化状态。 */
export interface ExplanationPanelProps {
    /** 折叠标题，默认保留现有说明标题。 */
    title?: string;
    /** 折叠项标识，页面可保留原有名称。 */
    name?: string;
}
