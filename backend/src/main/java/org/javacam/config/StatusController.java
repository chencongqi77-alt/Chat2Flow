package org.javacam.config;

import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;
import org.springframework.dao.DataAccessException;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@RestController
class StatusController {
    record ServiceHealth(String service, String status, String version, String module) {}
    record Status(DatabaseMapper.DatabaseStatus database, ServiceHealth kesearch, ServiceHealth pageindex) {}

    private final DatabaseMapper database;
    private final RestClient client;
    private final String kesearchUrl;
    private final String pageindexUrl;

    StatusController(DatabaseMapper database, @Value("${javacam.kesearch.url}") String kesearchUrl,
                     @Value("${javacam.pageindex.url}") String pageindexUrl) {
        this.database = database;
        this.kesearchUrl = kesearchUrl;
        this.pageindexUrl = pageindexUrl;
        var transport = new SimpleClientHttpRequestFactory();
        transport.setConnectTimeout(Duration.ofSeconds(1));
        transport.setReadTimeout(Duration.ofSeconds(2));
        this.client = RestClient.builder().requestFactory(transport).build();
    }

    @GetMapping("/api/status")
    Status status() {
        DatabaseMapper.DatabaseStatus result;
        try {
            result = database.probe();
        } catch (DataAccessException unavailable) {
            result = new DatabaseMapper.DatabaseStatus("down", null, null);
        }
        return new Status(result, probe("kesearch", kesearchUrl), probe("pageindex", pageindexUrl));
    }

    private ServiceHealth probe(String service, String url) {
        try {
            var response = client.get().uri(url + "/health").retrieve().body(ServiceHealth.class);
            if (response != null && service.equals(response.service()) && "up".equals(response.status())) {
                return response;
            }
        } catch (RestClientException unavailable) {
            // A stopped Compose profile must leave the other probes accessible.
        }
        return new ServiceHealth(service, "down", null, null);
    }

    @GetMapping(value = "/api/sample.pdf", produces = MediaType.APPLICATION_PDF_VALUE)
    Resource sampleDocument() {
        return new ClassPathResource("sample.pdf");
    }
}
