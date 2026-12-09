package org.javacam.catalog;

import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
interface CatalogMapper {
    record StoredTopic(String id, String parentId, String name, String nameZh, String number, int position) {}
    record PaperRow(String id, String title, int year, String url, String pdf) {}
    record NewEvidence(String paperId, String data) {}
    record EvidenceRow(String paperId, String summary, String metadata) {}
    record Membership(String topicId, String paperId, boolean direct, int position) {}
    record Recommendation(String topicId, String paperId, int rank) {}
    record TopicRow(String id, String parentId, String name, String nameZh, String number, int paperCount, int directCount) {}
    record Tag(String paperId, String topicId) {}
    record PaperLabel(String paperId, String label) {}
    record YearCount(int year, int count) {}

    @Select("SELECT fingerprint FROM catalog_import WHERE id=1 FOR UPDATE")
    String lockImport();
    @Update("UPDATE catalog_import SET fingerprint=#{fingerprint}, imported_at=CURRENT_TIMESTAMP(6) WHERE id=1")
    void finishImport(String fingerprint);
    @Select("SELECT id FROM catalog_paper")
    List<String> storedPaperIds();
    String PAPER_IDS = "<foreach collection='ids' item='id' open='(' separator=',' close=')'>#{id}</foreach>";
    @Delete("<script>DELETE FROM catalog_recommendation WHERE paper_id IN " + PAPER_IDS + "</script>")
    void deletePaperRecommendations(@Param("ids") List<String> ids);
    @Delete("<script>DELETE FROM catalog_membership WHERE paper_id IN " + PAPER_IDS + "</script>")
    void deletePaperMemberships(@Param("ids") List<String> ids);
    @Delete("<script>DELETE FROM catalog_paper_label WHERE paper_id IN " + PAPER_IDS + "</script>")
    void deletePaperLabels(@Param("ids") List<String> ids);
    @Delete("<script>DELETE FROM catalog_paper WHERE id IN " + PAPER_IDS + "</script>")
    void deletePapers(@Param("ids") List<String> ids);
    @Update("UPDATE catalog_topic SET active=FALSE WHERE active=TRUE")
    void archiveTopics();
    @Delete("DELETE FROM catalog_recommendation")
    void clearRecommendations();
    @Delete("DELETE FROM catalog_membership")
    void clearMemberships();
    @Delete("DELETE FROM catalog_paper_label")
    void clearLabels();
    @Delete("DELETE FROM catalog_paper_evidence")
    void clearEvidence();
    void saveTopics(@Param("rows") List<StoredTopic> rows);
    void savePapers(@Param("rows") List<PaperRow> rows);
    void saveEvidence(@Param("rows") List<NewEvidence> rows);
    void saveMemberships(@Param("rows") List<Membership> rows);
    void saveRecommendations(@Param("rows") List<Recommendation> rows);
    void saveLabels(@Param("rows") List<PaperLabel> rows);

    List<TopicRow> topics(@Param("q") String query);
    int countPapers(@Param("q") String query);
    @Select("SELECT COUNT(*) FROM catalog_topic WHERE active=TRUE AND id=#{id}")
    int topicExists(String id);
    @Select("SELECT id,title,year,url,pdf FROM catalog_paper WHERE active=TRUE AND id=#{id}")
    PaperRow findPaper(String id);
    List<PaperRow> papers(@Param("topicId") String topicId, @Param("q") String query, @Param("title") String title, @Param("year") Integer year,
                          @Param("label") String label, @Param("sort") String sort, @Param("offset") long offset, @Param("size") Integer size);
    List<YearCount> years(@Param("topicId") String topicId, @Param("q") String query, @Param("title") String title,
                          @Param("label") String label);
    List<Tag> tags(@Param("ids") List<String> ids);
    List<PaperLabel> labels(@Param("ids") List<String> ids);
    List<EvidenceRow> evidence(@Param("ids") List<String> ids, @Param("detail") boolean detail);

}
