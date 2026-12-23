package com.claimshield.controller;

import com.claimshield.model.ClaimRecord;
import com.claimshield.repository.ClaimRepository;
import com.claimshield.service.FraudRiskService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
@CrossOrigin(origins = "*")
public class ClaimsController {

    private final ClaimRepository claimRepository;
    private final FraudRiskService fraudRiskService;

    public ClaimsController(ClaimRepository claimRepository, FraudRiskService fraudRiskService) {
        this.claimRepository = claimRepository;
        this.fraudRiskService = fraudRiskService;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of(
                "status", "UP",
                "service", "claimshield-spring-service",
                "javaVersion", System.getProperty("java.version"),
                "timestamp", Instant.now().toString()
        );
    }

    @GetMapping("/claims")
    public List<ClaimRecord> listClaims(@RequestParam(required = false) String riskLevel) {
        if (riskLevel != null && !riskLevel.isBlank()) {
            return claimRepository.findByRiskLevelOrderByRiskScoreDesc(riskLevel);
        }
        return claimRepository.findAll();
    }

    @PostMapping("/claims")
    public ResponseEntity<Map<String, Object>> submitClaim(@Valid @RequestBody ClaimRecord claim) {
        if (claim.getClaimNumber() == null || claim.getClaimNumber().isBlank()) {
            claim.setClaimNumber("CLM-SB-" + (100000 + new Random().nextInt(899999)));
        }
        Map<String, Object> assessment = fraudRiskService.score(claim);
        ClaimRecord saved = claimRepository.save(claim);
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
                "claim", saved,
                "assessment", assessment
        ));
    }

    @PostMapping("/predict")
    public Map<String, Object> predictOnly(@Valid @RequestBody ClaimRecord claim) {
        return fraudRiskService.score(claim);
    }

    @GetMapping("/claims/{id}")
    public ResponseEntity<ClaimRecord> getClaim(@PathVariable Long id) {
        return claimRepository.findById(id)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }
}
